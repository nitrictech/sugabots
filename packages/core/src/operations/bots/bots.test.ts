import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	seedBot,
	seedConnector,
	seedModelProvider,
	unique,
} from "../../authentication/seed.test-support.ts";
import { bot, project } from "../../database/schema.ts";
import { closeDatabase, onDatabase } from "../../database/testing.ts";
import type { Principal } from "../../principal.ts";
import {
	authenticators,
	buildWorld,
	everyKindOfPrincipal,
	principals,
	type World,
} from "../../proofs/world.test-support.ts";
import { type CallOperation, operationOutcome, servedOperations } from "../testing.ts";

/** The model workspace A offers, which the bots these cases make run on. */
const OFFERED = "offered-model";

/**
 * What the bots operations do beyond the rule `permissions.test.ts` states
 * for each: what an admin is shown of a personal bot they may only restrict,
 * what a bot may change of itself, and a member's Personal Assistants, made
 * and deleted whatever their role, even as they leave.
 *
 * The world is `buildWorld`'s: in workspace A, Ed (an editor) made the public
 * bot Pub and his personal bot Personal, and has a Personal Assistant.
 */
describe("the bots operations, beyond who may call them", () => {
	let world: World;
	let call: CallOperation;
	let as: ReturnType<typeof principals>;
	let a: World["a"];
	let who: Awaited<ReturnType<typeof everyKindOfPrincipal>>;

	beforeAll(async () => {
		world = await buildWorld();
		a = world.a;
		call = await servedOperations();
		as = principals(await authenticators());
		who = await everyKindOfPrincipal(world, as);
		await seedModelProvider(a.workspace, { models: [{ modelId: OFFERED }] });
	});

	afterAll(async () => {
		await closeDatabase();
	});

	it("opens one personal project per member and bot, including simultaneous first chats", async () => {
		const open = (member: Principal, botId: string) => call(member, "bots.open", { botId });
		const listed = async (member: Principal) =>
			(await call(member, "bots.list", { workspace: a.workspace })).find(
				(bot) => bot.id === a.pub.id,
			);
		expect((await listed(who.ed))?.defaultProjectId).toBeNull();
		const [first, second, erin, personal, elsewhere] = await Promise.all([
			open(who.ed, a.pub.id),
			open(who.ed, a.pub.id),
			open(who.erin, a.pub.id),
			open(who.ed, a.personal.id),
			open(who.ed, world.b.bot.id),
		]);
		expect(first).toEqual(second);
		expect(new Set([first, erin, personal, elsewhere].map((p) => p.projectId)).size).toBe(4);
		expect((await listed(who.ed))?.defaultProjectId).toBe(first.projectId);
		expect((await listed(who.erin))?.defaultProjectId).toBe(erin.projectId);
		expect(await operationOutcome(call, who.admin, "bots.open", { botId: a.personal.id })).toBe(
			"ResourceHidden",
		);

		await call(who.ed, "bots.update", { botId: a.pub.id, changes: { model: OFFERED } });
		const start = async (projectId: string, message: string) =>
			(
				await call(who.ed, "chats.startProjectChat", {
					projectId,
					retryKey: crypto.randomUUID(),
					message,
				})
			).chat;
		const [one, two] = await Promise.all([
			start(first.projectId, "seahorse proposal"),
			start(second.projectId, "oyster proposal"),
		]);
		expect(one.id).not.toBe(two.id);
		const { chats } = await call(who.ed, "chats.projectChats", first);
		expect(chats.map(({ chat }) => chat.id).sort()).toEqual([one.id, two.id].sort());
		expect((await call(who.ed, "chats.projectChats", personal)).chats).toEqual([]);
		expect((await call(who.ed, "chats.projectChats", elsewhere)).chats).toEqual([]);
		expect((await call(who.erin, "chats.projectChats", erin)).chats).toEqual([]);

		const search = async (caller: Principal, workspace = a.workspace) =>
			(await call(caller, "workspaces.search", { workspace, query: "seahorse" })).messages;
		expect(await search(who.ed)).toHaveLength(1);
		expect(await search(who.ed, world.b.workspace)).toEqual([]);
		const file = await call(who.ed, "files.create", { ...first, kind: "markdown" });
		await call(who.ed, "bots.addManager", { botId: a.pub.id, memberId: a.erin });
		expect((await listed(who.erin))?.permissions.update).toBe(true);
		expect(
			await operationOutcome(call, who.erin, "projectComputer.reset", {
				projectId: a.pub.defaultProject,
			}),
		).toBe("ActionForbidden");
		expect(
			await operationOutcome(call, who.erin, "chats.projectChats", { projectId: a.project }),
		).toBe("ResourceHidden");
		for (const other of [who.erin, who.admin, who.owner]) {
			expect(await search(other)).toEqual([]);
			expect(await operationOutcome(call, other, "chats.get", { chatId: one.id, limit: 1 })).toBe(
				"ResourceHidden",
			);
			expect(await operationOutcome(call, other, "files.get", { fileId: file.fileId })).toBe(
				"ResourceHidden",
			);
			expect(await operationOutcome(call, other, "connectors.list", first)).toBe("ResourceHidden");
			expect(await operationOutcome(call, other, "automations.list", first)).toBe("ResourceHidden");
			expect(await operationOutcome(call, other, "projectComputer.get", first)).toBe(
				"ResourceHidden",
			);
		}
		const projects = await call(who.ed, "projects.list", { workspace: a.workspace });
		expect(projects.map(({ id }) => id)).not.toContain(first.projectId);
		expect(await operationOutcome(call, who.admin, "projects.join", first)).toBe("ResourceHidden");
		expect(
			await operationOutcome(call, who.ed, "projects.addMember", { ...first, memberId: a.erin }),
		).toBe("ActionForbidden");
	});

	it("keeps direct connectors out of projects even for a Manager with the connector ID", async () => {
		const { projectId } = await call(who.erin, "bots.open", { botId: a.pub.id });
		const connectorId = await seedConnector(a.workspace, projectId);
		const shared = { projectId: a.project };
		expect(await call(who.admin, "connectors.listProjectBots", shared)).toEqual([]);
		expect(
			await operationOutcome(call, who.admin, "connectors.setOnInProject", {
				...shared,
				connectorId,
				on: true,
				addressRevision: 1,
			}),
		).toBe("ResourceHidden");
	});

	it("lists only the identity and restriction permissions of another member's personal bot", async () => {
		await onDatabase((db) =>
			db
				.update(bot)
				.set({
					instructions: "Private instructions",
					description: "Private description",
				})
				.where(eq(bot.id, a.personal.id)),
		);
		const list = (principal: Principal) => call(principal, "bots.list", { workspace: a.workspace });
		const shown = (await list(who.admin)).find(({ id }) => id === a.personal.id);
		expect(shown).toMatchObject({
			id: a.personal.id,
			defaultProjectId: a.personal.defaultProject,
			permissions: { talk: false, delete: true, update: false },
		});
		expect(shown).not.toHaveProperty("instructions");
		expect(shown).not.toHaveProperty("description");
		expect(shown).not.toHaveProperty("model");
		expect((await list(who.ed)).find(({ id }) => id === a.personal.id)).toHaveProperty(
			"instructions",
			"Private instructions",
		);
	});

	it("requires a bot to propose instructions through the approval flow", async () => {
		expect(
			await operationOutcome(call, who.pubInOwnChats, "bots.update", {
				botId: a.pub.id,
				changes: { instructions: "Triage support requests." },
			}),
		).toBe("ActionForbidden");
	});

	it("hides removal of any personal bot from unrelated editors and outsiders", async () => {
		for (const { id } of [a.personal, a.assistant]) {
			for (const caller of [who.erin, who.outsider]) {
				await expect(call(caller, "bots.remove", { botId: id })).rejects.toMatchObject({
					_tag: "ResourceHidden",
					resource: "bot",
				});
			}
		}
	});

	it("lets a viewer make personal bots, manage them and delete them, and no public or private one", async () => {
		const made = (visibility: "public" | "personal") =>
			operationOutcome(call, who.vi, "bots.create", {
				workspace: a.workspace,
				name: `Bot ${unique()}`,
				model: OFFERED,
				visibility,
			});
		expect(await made("public")).toBe("ActionForbidden");

		const personal = await call(who.vi, "bots.create", {
			workspace: a.workspace,
			name: `Notes ${unique()}`,
			model: OFFERED,
			visibility: "personal",
		});
		expect(personal).toMatchObject({
			visibility: "personal",
			pinned: true,
			permissions: { talk: true, update: true, delete: true },
		});
		const renamed = await call(who.vi, "bots.update", {
			botId: personal.id,
			changes: { name: `Renamed ${unique()}`, instructions: "Keep my notes." },
		});
		expect(renamed).toMatchObject({ instructions: "Keep my notes." });
		await call(who.vi, "bots.remove", { botId: personal.id });
		expect(await onDatabase((db) => db.select().from(bot).where(eq(bot.id, personal.id)))).toEqual(
			[],
		);
	});

	it("refuses settings changes once deletion starts and lets the creator finish deletion", async () => {
		const deleting = await seedBot(a.workspace, { createdById: a.ed });
		await onDatabase((db) =>
			db.update(project).set({ deleting: true }).where(eq(project.id, deleting.defaultProject)),
		);

		expect(
			await operationOutcome(call, who.ed, "bots.update", {
				botId: deleting.id,
				changes: { name: "Renamed" },
			}),
		).toBe("ResourceHidden");
		await call(who.ed, "bots.remove", { botId: deleting.id });
		expect(await onDatabase((db) => db.select().from(bot).where(eq(bot.id, deleting.id)))).toEqual(
			[],
		);
	});

	it("deletes a member's Personal Assistant for them, as a bot, leaving them in the workspace with their others", async () => {
		const assistant = await seedBot(a.workspace, { assistantOf: a.ed, visibility: "personal" });

		await call(who.ed, "bots.remove", { botId: assistant.id });

		const listed = (await call(who.ed, "bots.list", { workspace: a.workspace })).map(
			({ id }) => id,
		);
		expect(listed).not.toContain(assistant.id);
		expect(listed).toContain(a.assistant.id);
	});
});
