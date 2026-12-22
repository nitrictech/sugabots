import type { NewBot, SystemBotKey } from "@sugabots/contracts";
import {
	AssistantHandleFixed,
	AssistantInstructionsManaged,
	BotManagerIneligible,
	EmptyBotUpdate,
	LastBotManager,
} from "@sugabots/contracts/errors/bots";
import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { ModelNotEnabled } from "@sugabots/contracts/errors/providers";
import type { InputOf, RequestOperationName } from "@sugabots/contracts/operations";
import { and, eq } from "drizzle-orm";
import { type Context, Effect, Layer } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { seedBot, seedModelProvider } from "../../authentication/seed.test-support.ts";
import { Turns } from "../../chats/turns/turns.ts";
import { Computers } from "../../computers/computers.ts";
import { ProjectComputers } from "../../computers/project-computers.ts";
import { EventOutbox } from "../../database/events/outbox.ts";
import { bot, member, membership, pinnedBot } from "../../database/schema.ts";
import {
	closeDatabase,
	holdTransaction,
	onDatabase,
	type Promised,
	runOnPostgres,
	servedOnPostgres,
	waitUntilWaitingOnLocks,
} from "../../database/testing.ts";
import {
	addTestMemberships,
	createTestMember,
	createTestWorkspace,
	createWorkspaceFixture,
} from "../../database/workspace.test-support.ts";
import { remove } from "../../operations/bots/remove.ts";
import { type CallOperation, servedOperations } from "../../operations/testing.ts";
import type { MemberSession } from "../../principal.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import { unimplemented } from "../../testing.ts";
import { Membership } from "../membership/membership.ts";
import { LeadsProjects } from "../projects/project-leads.ts";
import { defaultProjectOf } from "../projects/project-reads.ts";
import { ProjectStore } from "../projects/project-store.ts";
import { Projects } from "../projects/projects.ts";
import { seedProject } from "../projects/seed.test-support.ts";
import { BotStore } from "./bot-store.ts";
import { Bots } from "./bots.ts";
import { STARTER_BOT_INSTRUCTIONS } from "./starter-bot-instructions.ts";
import { StarterBots } from "./starter-bots.ts";

/** Bots run only on a model the workspace offers, which here is `OFFERED`. */
const OFFERED = "offered-model";
const ALSO_OFFERED = "also-offered-model";

/**
 * A workspace's bots, through the bots operations as a member signed in calls
 * them, against Postgres: what the `Bots` service and its store do with what
 * each is asked. Which principal may call each is the table in
 * `operations/bots/bots.test.ts`.
 */
describe.skipIf(!process.env.DATABASE_URL)("administering bots", () => {
	let bots: Promised<BotStore.Interface>;
	let starterBots: Promised<StarterBots.Interface>;
	let callOperation: CallOperation;
	let signIn: (memberId: string) => Promise<MemberSession>;
	/** The `Bots` service over a computer provider these cases control. */
	let deletionServices: Context.Context<
		| Bots.Service
		| Membership.Service
		| Projects.Service
		| ProjectComputers.Service
		| Turns.ApprovalWithdrawals.Service
	>;
	/** The bots operations as the workspace's administrator. */
	let administration: ReturnType<typeof botsAs>;
	let workspaceId: string;
	let creatorId: string;
	/** The projects whose computers were destroyed, in order. */
	let destroyedComputers: string[] = [];
	let providerReachable = true;

	beforeAll(async () => {
		bots = await servedOnPostgres(BotStore.Service, BotStore.layer);
		starterBots = await servedOnPostgres(StarterBots.Service, StarterBots.layer);
		callOperation = await servedOperations();
		const signedIn = principals(await authenticators());
		signIn = (memberId) => signedIn.member(memberId);
		deletionServices = await runOnPostgres(
			Effect.context<
				| Bots.Service
				| Membership.Service
				| Projects.Service
				| ProjectComputers.Service
				| Turns.ApprovalWithdrawals.Service
			>().pipe(
				Effect.provide([
					Bots.layer.pipe(
						Layer.provide(Layer.succeed(EventOutbox.Service, { publish: () => Effect.void })),
					),
					unimplemented(Membership.Service),
					unimplemented(Turns.ApprovalWithdrawals.Service, {
						afterAccessChange: () => Effect.void,
					}),
					unimplemented(Projects.Service),
					unimplemented(ProjectComputers.Service, {
						destroy: ({ project }) =>
							providerReachable
								? Effect.sync(() => {
										destroyedComputers.push(project.value);
									})
								: Effect.fail(
										new Computers.Unavailable({ provider: "opensandbox", cause: "unreachable" }),
									),
					}),
				]),
			),
		);
	});

	/** The bots operations, each called for `memberId` signed in, by the names these cases use. */
	const botsAs = (memberId: string) => {
		const as =
			<Name extends RequestOperationName>(name: Name) =>
			async (input: InputOf<Name>) =>
				callOperation(await signIn(memberId), name, input);
		return {
			list: as("bots.list"),
			create: ({ workspace, bot }: { workspace: string; bot: NewBot }) =>
				as("bots.create")({ workspace, ...bot }),
			update: as("bots.update"),
			addManager: as("bots.addManager"),
			removeManager: as("bots.removeManager"),
			managers: as("bots.listManagers"),
			remove: as("bots.remove"),
			setPinned: ({ botId, pinned }: { botId: string; pinned: boolean }) =>
				as(pinned ? "bots.pin" : "bots.unpin")({ botId }),
			setSystemBotModel: ({
				workspace,
				key,
				model,
			}: {
				workspace: string;
				key: SystemBotKey;
				model: string;
			}) => as("systemBots.update")({ workspace, key, model }),
		};
	};

	/**
	 * Deletes the bot `botId` for `memberId`, its manager, with a computer provider the test controls.
	 */
	const removeWithComputer = async (memberId: string, botId: string) => {
		const principal = await signIn(memberId);
		return runOnPostgres(
			remove
				.run(principal, { botId }, { kind: "request" })
				.pipe(Effect.provideContext(deletionServices)),
		);
	};

	/** The bot `botId` as the workspace's bots list shows it to `as`. */
	const listedTo = async (as: ReturnType<typeof botsAs>, botId: string) =>
		(await as.list({ workspace: workspaceId })).find((one) => one.id === botId);

	afterAll(async () => {
		await closeDatabase();
	});

	beforeEach(async () => {
		destroyedComputers = [];
		providerReachable = true;
		const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const {
			workspace: space,
			members: { somebody },
		} = await createWorkspaceFixture(
			{ name: stamp, slug: `models-${stamp}` },
			{ somebody: { name: "Ada", email: `ada-${stamp}@example.com`, role: "admin" } },
		);
		workspaceId = space.id;
		creatorId = somebody.id;
		administration = botsAs(creatorId);
		await seedModelProvider(workspaceId, {
			models: [
				{ modelId: OFFERED },
				{ modelId: ALSO_OFFERED },
				{ modelId: "switched-off", enabled: false },
			],
		});
	});

	it("creates a bot on a model the workspace offers", async () => {
		const made = await administration.create({
			workspace: workspaceId,
			bot: {
				name: "Triage",
				model: OFFERED,
			},
		});

		expect(made.model).toBe(OFFERED);
	});

	it("names who added a bot, and nobody once it has no creator", async () => {
		const made = await administration.create({
			workspace: workspaceId,
			bot: { name: "Triage", model: OFFERED },
		});
		const [creator] = await onDatabase((db) =>
			db.select().from(member).where(eq(member.id, creatorId)),
		);

		expect(made.createdBy).toEqual({
			id: creatorId,
			name: "Ada",
			email: creator?.email,
			image: null,
		});

		await onDatabase((db) => db.update(bot).set({ createdById: null }).where(eq(bot.id, made.id)));
		expect((await listedTo(administration, made.id))?.createdBy).toBeNull();
	});

	it.each(["unknown-model", "switched-off"])(
		"refuses to create a bot on %s, and creates nothing",
		async (model) => {
			await expect(
				administration.create({ workspace: workspaceId, bot: { name: "Triage", model } }),
			).rejects.toBeInstanceOf(ModelNotEnabled);

			expect(
				await onDatabase((db) => db.select().from(bot).where(eq(bot.workspaceId, workspaceId))),
			).toEqual([]);
		},
	);

	it("refuses to move a bot to a model the workspace does not offer, but lets it be cleared", async () => {
		const made = await administration.create({
			workspace: workspaceId,
			bot: {
				name: "Triage",
				model: OFFERED,
			},
		});

		await expect(
			administration.update({ botId: made.id, changes: { model: "switched-off" } }),
		).rejects.toBeInstanceOf(ModelNotEnabled);
		expect(
			(await administration.update({ botId: made.id, changes: { model: null } })).model,
		).toBeNull();
	});

	it("refuses a change that changes nothing", async () => {
		const made = await administration.create({
			workspace: workspaceId,
			bot: {
				name: "Triage",
				model: OFFERED,
			},
		});

		await expect(administration.update({ botId: made.id, changes: {} })).rejects.toBeInstanceOf(
			EmptyBotUpdate,
		);
	});

	it("sets a system bot up only on a model the workspace offers", async () => {
		await bots.createSystemBots({ workspaceId, createdById: creatorId });

		await expect(
			administration.setSystemBotModel({
				workspace: workspaceId,
				key: "compact",
				model: "unknown-model",
			}),
		).rejects.toBeInstanceOf(ModelNotEnabled);
		expect(
			(
				await administration.setSystemBotModel({
					workspace: workspaceId,
					key: "compact",
					model: OFFERED,
				})
			).model,
		).toBe(OFFERED);
	});

	it("refuses what a viewer may not do, and hides a bot from somebody outside the workspace", async () => {
		const made = await administration.create({
			workspace: workspaceId,
			bot: { name: "Triage", model: OFFERED },
		});
		const viewer = await createTestMember({ name: "Lee" }, { workspaceId, role: "viewer" });
		const stranger = await createTestMember({ name: "Kim" });

		await expect(
			botsAs(viewer.id).create({
				workspace: workspaceId,
				bot: { name: "Scout", model: OFFERED },
			}),
		).rejects.toBeInstanceOf(ActionForbidden);
		await expect(
			botsAs(viewer.id).setSystemBotModel({
				workspace: workspaceId,
				key: "compact",
				model: OFFERED,
			}),
		).rejects.toBeInstanceOf(ActionForbidden);
		await expect(
			administration.addManager({ botId: made.id, memberId: viewer.id }),
		).rejects.toBeInstanceOf(BotManagerIneligible);
		await expect(
			administration.addManager({ botId: made.id, memberId: stranger.id }),
		).rejects.toMatchObject({ _tag: "NotInWorkspace" });
		expect(await listedTo(botsAs(viewer.id), made.id)).toMatchObject({ id: made.id });
		await expect(botsAs(stranger.id).remove({ botId: made.id })).rejects.toBeInstanceOf(
			ResourceHidden,
		);
	});

	/** Lee, an editor in the workspace. */
	const anEditor = async () => {
		const editor = await createTestMember(
			{ name: "Lee", email: `lee-${crypto.randomUUID()}@example.com` },
			{ workspaceId, role: "editor" },
		);
		return editor.id;
	};

	it("requires management rights to enable computer use on the bot", async () => {
		const asEditor = botsAs(await anEditor());
		const admins = await administration.create({
			workspace: workspaceId,
			bot: { name: "Triage", model: OFFERED },
		});

		await expect(
			asEditor.update({ botId: admins.id, changes: { usesComputer: true } }),
		).rejects.toBeInstanceOf(ActionForbidden);
		const own = await asEditor.create({
			workspace: workspaceId,
			bot: { name: "Scout", model: OFFERED, usesComputer: true },
		});
		expect(own.usesComputer).toBe(true);
		expect(
			(await asEditor.update({ botId: own.id, changes: { usesComputer: false } })).usesComputer,
		).toBe(false);
	});

	it("destroys a deleted bot's computer, and keeps the bot when its provider can't be reached", async () => {
		const made = await administration.create({
			workspace: workspaceId,
			bot: { name: "Builder", model: OFFERED },
		});

		providerReachable = false;
		await expect(removeWithComputer(creatorId, made.id)).rejects.toMatchObject({
			_tag: "ComputerUnavailable",
		});
		expect(
			await onDatabase((db) => db.select({ id: bot.id }).from(bot).where(eq(bot.id, made.id))),
		).toEqual([{ id: made.id }]);

		providerReachable = true;
		const ownProject = await runOnPostgres(defaultProjectOf(made.id));
		await removeWithComputer(creatorId, made.id);
		expect(destroyedComputers).toEqual([ownProject]);
		expect(await onDatabase((db) => db.select().from(bot).where(eq(bot.id, made.id)))).toEqual([]);
	});

	it("keeps a bot's computer when its deletion is refused for a lead chosen meanwhile", async () => {
		const made = await administration.create({
			workspace: workspaceId,
			bot: { name: "Builder", model: OFFERED },
		});
		const launch = await onDatabase((db) =>
			seedProject(db, { workspaceId, name: "Launch", slug: "launch" }),
		);
		if (!launch) throw new Error("could not create the project");
		const choosing = holdTransaction(
			Effect.flatMap(ProjectStore.Service, (projects) =>
				projects.update(workspaceId, launch.id, { leadBotId: made.id }),
			).pipe(Effect.provide(ProjectStore.layer)),
		);
		await choosing.held;

		const removing = removeWithComputer(creatorId, made.id);
		await waitUntilWaitingOnLocks(1);
		await choosing.release();

		await expect(removing).rejects.toBeInstanceOf(LeadsProjects);
		expect(destroyedComputers).toEqual([]);
	});

	it("pins a bot to the actor's sidebar and takes it off again", async () => {
		const asEditor = botsAs(await anEditor());
		const made = await administration.create({
			workspace: workspaceId,
			bot: { name: "Triage", model: OFFERED },
		});

		expect(await asEditor.setPinned({ botId: made.id, pinned: true })).toMatchObject({
			pinned: true,
		});
		expect(await asEditor.setPinned({ botId: made.id, pinned: false })).toMatchObject({
			pinned: false,
		});
		expect(await listedTo(administration, made.id)).toMatchObject({ pinned: true });
	});

	describe("a starter bot", () => {
		const giveTo = async (memberId: string) => {
			const given = await starterBots.give({ workspaceId, memberId, model: OFFERED });
			if (!given) throw new Error("No starter bot given");
			return given;
		};

		it("is a personal bot of its member's, pinned for them, with the guide's instructions", async () => {
			const leeId = await anEditor();

			const given = await giveTo(leeId);

			expect(given).toMatchObject({
				name: "Assistant",
				handle: "assistant",
				visibility: "personal",
				createdById: leeId,
				assistantOf: null,
				model: OFFERED,
				instructions: STARTER_BOT_INSTRUCTIONS,
			});
			const pins = await onDatabase((db) =>
				db
					.select({ memberId: pinnedBot.memberId })
					.from(pinnedBot)
					.where(eq(pinnedBot.botId, given.id)),
			);
			expect(pins).toEqual([{ memberId: leeId }]);
		});

		it("shares its name and handle with other members' starter bots, but not a public bot's handle", async () => {
			const first = await giveTo(await anEditor());
			const second = await giveTo(await anEditor());
			expect(second).toMatchObject({ name: first.name, handle: first.handle });

			await administration.create({
				workspace: workspaceId,
				bot: { name: "Assistant", model: OFFERED },
			});
			const third = await giveTo(await anEditor());
			expect(third).toMatchObject({ name: "Assistant", handle: "assistant-2" });
		});

		it("is its member's to change as any personal bot of theirs, instructions and handle included", async () => {
			const leeId = await anEditor();
			const given = await giveTo(leeId);

			expect(
				await botsAs(leeId).update({
					botId: given.id,
					changes: { instructions: "Be brief.", handle: "lees-guide" },
				}),
			).toMatchObject({ instructions: "Be brief.", handle: "lees-guide" });
		});

		it("is not given to a member who already has a personal bot there", async () => {
			const leeId = await anEditor();
			await botsAs(leeId).create({
				workspace: workspaceId,
				bot: { name: "Diary", model: OFFERED, visibility: "personal" },
			});

			expect(
				await starterBots.give({ workspaceId, memberId: leeId, model: OFFERED }),
			).toBeUndefined();
		});

		it("is not made on a model the workspace does not offer", async () => {
			await expect(
				starterBots.give({ workspaceId, memberId: await anEditor(), model: "switched-off" }),
			).rejects.toBeInstanceOf(ModelNotEnabled);
		});

		it("is not given to a member who has left", async () => {
			const leeId = await anEditor();
			await onDatabase((db) =>
				db
					.delete(membership)
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.memberId, leeId))),
			);

			await expect(
				starterBots.give({ workspaceId, memberId: leeId, model: OFFERED }),
			).rejects.toBeInstanceOf(ResourceHidden);
		});
	});

	describe("a Personal Assistant", () => {
		it("lets its member change all but its instructions, handle and visibility", async () => {
			const assistant = await seedBot(workspaceId, {
				assistantOf: creatorId,
				visibility: "personal",
			});

			expect(
				await administration.update({
					botId: assistant.id,
					changes: {
						name: "Friday",
						color: "green",
						description: "Mine",
						model: ALSO_OFFERED,
						disabledTools: ["automations"],
						naturalBrowsing: true,
					},
				}),
			).toMatchObject({
				name: "Friday",
				description: "Mine",
				model: ALSO_OFFERED,
				disabledTools: ["automations"],
				naturalBrowsing: true,
			});
			const fixed = [
				[{ handle: "friday" }, AssistantHandleFixed],
				[{ instructions: "Be brief." }, AssistantInstructionsManaged],
			] as const;
			for (const [changes, refusal] of fixed) {
				await expect(
					administration.update({ botId: assistant.id, changes }),
				).rejects.toBeInstanceOf(refusal);
			}
		});

		it("is shown to an admin as another member's personal bot is: listed, but neither talked to nor changed", async () => {
			const assistant = await seedBot(workspaceId, {
				assistantOf: await anEditor(),
				visibility: "personal",
			});

			expect(await listedTo(administration, assistant.id)).toMatchObject({
				assistant: true,
				permissions: { talk: false },
			});
			await expect(
				administration.update({ botId: assistant.id, changes: { name: "Friday" } }),
			).rejects.toBeInstanceOf(ResourceHidden);
		});
	});

	describe("a bot the actor did not make", () => {
		it("separates Shared bot management from workspace roles and creator history", async () => {
			const editorId = await anEditor();
			const creator = botsAs(editorId);
			const { id: botId } = await creator.create({
				workspace: workspaceId,
				bot: { name: "Triage", model: OFFERED },
			});
			const rename = { botId, changes: { name: "Sorter" } };
			expect(await creator.managers({ botId })).toMatchObject([{ memberId: editorId }]);
			await expect(administration.update(rename)).rejects.toBeInstanceOf(ActionForbidden);
			await expect(administration.remove({ botId })).rejects.toBeInstanceOf(ActionForbidden);

			await creator.addManager({ botId, memberId: creatorId });
			await administration.removeManager({ botId, memberId: editorId });
			await expect(creator.update(rename)).rejects.toBeInstanceOf(ActionForbidden);
			expect(await administration.update(rename)).toMatchObject({ name: "Sorter" });
			await expect(
				administration.removeManager({ botId, memberId: creatorId }),
			).rejects.toBeInstanceOf(LastBotManager);
			expect(await administration.managers({ botId })).toMatchObject([{ memberId: creatorId }]);
		});

		it("names nobody as its creator once they have left the workspace, though they are in another", async () => {
			const editorId = await anEditor();
			const made = await botsAs(editorId).create({
				workspace: workspaceId,
				bot: { name: "Triage", model: OFFERED },
			});
			const elsewhere = await createTestWorkspace({
				name: "Elsewhere",
				slug: `elsewhere-${crypto.randomUUID()}`,
			});
			await addTestMemberships({ workspaceId: elsewhere.id, memberId: editorId, role: "editor" });
			await onDatabase((db) =>
				db
					.delete(membership)
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.memberId, editorId))),
			);

			const listed = await administration.list({ workspace: workspaceId });
			expect(listed.find((one) => one.id === made.id)?.createdBy).toBeNull();
		});

		it("lets an administrator see another member's personal bot and delete it, but neither change nor talk to it", async () => {
			const made = await botsAs(await anEditor()).create({
				workspace: workspaceId,
				bot: { name: "Diary", model: OFFERED, visibility: "personal" },
			});

			expect(await listedTo(administration, made.id)).toMatchObject({
				name: "Diary",
				permissions: { talk: false },
			});
			await expect(
				administration.update({ botId: made.id, changes: { name: "Journal" } }),
			).rejects.toBeInstanceOf(ResourceHidden);
			await administration.remove({ botId: made.id });
			expect(await onDatabase((db) => db.select().from(bot).where(eq(bot.id, made.id)))).toEqual(
				[],
			);
		});

		it("limits an editor to using a Shared bot and keeps a Personal bot exclusive to its creator", async () => {
			const asEditor = botsAs(await anEditor());
			const shared = await administration.create({
				workspace: workspaceId,
				bot: { name: "Triage", model: OFFERED },
			});
			const hidden = await administration.create({
				workspace: workspaceId,
				bot: { name: "Ledger", model: OFFERED, visibility: "personal" },
			});

			expect(await listedTo(asEditor, shared.id)).toMatchObject({
				permissions: { talk: true, update: false },
			});
			await expect(
				asEditor.update({ botId: shared.id, changes: { name: "Mine now" } }),
			).rejects.toBeInstanceOf(ActionForbidden);
			await expect(asEditor.remove({ botId: shared.id })).rejects.toBeInstanceOf(ActionForbidden);
			await expect(
				administration.addManager({ botId: hidden.id, memberId: await anEditor() }),
			).rejects.toBeInstanceOf(ActionForbidden);
			expect(await listedTo(asEditor, hidden.id)).toBeUndefined();
			await expect(
				asEditor.update({ botId: hidden.id, changes: { name: "Mine now" } }),
			).rejects.toBeInstanceOf(ResourceHidden);
		});
	});
});
