import {
	type NewBot,
	PROJECT_DESCRIPTION_MAX_LENGTH,
	PROJECT_NAME_MAX_LENGTH,
	type ProjectColor,
	type ProjectVisibility,
} from "@sugabots/contracts";
import { ComputerUnavailable } from "@sugabots/contracts/errors/computers";
import {
	LastProjectManager,
	LeadsProjects,
	ProjectManagerIneligible,
	UnusableProjectName,
} from "@sugabots/contracts/errors/projects";
import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { InputOf, RequestOperationName } from "@sugabots/contracts/operations";
import { and, eq, isNotNull } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	seedBot,
	seedComputer,
	seedMessage,
	seedModelProvider,
	seedProjectChat,
} from "../../authentication/seed.test-support.ts";
import { runningTurns } from "../../chats/turns/testing.ts";
import { recordingFirstComputer } from "../../computers/testing.ts";
import { query } from "../../database/database.ts";
import {
	bot,
	botManager,
	botMember,
	computer,
	computerProvider,
	membership,
	message,
	pinnedBot,
	project,
	projectBot,
	projectBotChange,
	projectMember,
	projectRoleChange,
} from "../../database/schema.ts";
import {
	closeDatabase,
	databasePromises,
	holdTransaction,
	onDatabase,
	type Promised,
	runOnDatabase,
	waitUntilWaitingOnLocks,
} from "../../database/testing.ts";
import {
	addTestMemberships,
	createTestWorkspace,
	createWorkspaceFixture,
} from "../../database/workspace.test-support.ts";
import { type CallOperation, createReadyBot, servedOperations } from "../../operations/testing.ts";
import type { UserSession } from "../../principal.ts";
import { authenticators, principals } from "../../proofs/world.test-support.ts";
import { ProjectStore } from "./project-store.ts";

describe("projects", () => {
	let repository: Promised<Pick<ProjectStore.Interface, "update" | "remove">>;
	let callOperation: CallOperation;
	let signIn: (memberId: string) => Promise<UserSession>;

	let workspaceId: string;
	let otherWorkspaceId: string;
	let adminId: string;
	let editorId: string;
	let viewerId: string;
	let outsiderId: string;
	/** The public bot that leads the projects the cases make, in each workspace. */
	let leadId: string;
	let otherLeadId: string;

	beforeAll(async () => {
		const { update, remove } = await runOnDatabase(
			Effect.provide(ProjectStore.Service, ProjectStore.layer),
		);
		repository = databasePromises({ update, remove });
		callOperation = await servedOperations();
		const signedIn = principals(await authenticators());
		signIn = (memberId) => signedIn.member(memberId);
	});

	afterAll(async () => {
		await closeDatabase();
	});

	/** The projects operations, each called for `memberId` signed in, by the names these cases use. */
	const projectsAs = (memberId: string) => {
		const operation =
			<Name extends RequestOperationName>(name: Name) =>
			async (input: InputOf<Name>) =>
				callOperation(await signIn(memberId), name, input);
		return {
			list: operation("projects.list"),
			setPinned: operation("projects.setPinned"),
			create: operation("projects.create"),
			update: operation("projects.update"),
			remove: operation("projects.remove"),
			members: operation("projects.listMembers"),
			membersReaching: operation("projects.listMembersReaching"),
			addMember: operation("projects.addMember"),
			removeMember: operation("projects.removeMember"),
			changeRole: operation("projects.changeRole"),
			leave: operation("projects.leave"),
			join: operation("projects.join"),
			bots: operation("projects.listBots"),
			addBot: operation("projects.addBot"),
			removeBot: operation("projects.removeBot"),
		};
	};

	const create = (
		creatorId: string,
		input: { name: string; slug: string; color?: ProjectColor; visibility?: ProjectVisibility },
	) => projectsAs(creatorId).create({ workspace: workspaceId, leadBotId: leadId, ...input });
	const createIn = (
		inWorkspace: string,
		creatorId: string,
		input: { name: string; slug: string; visibility?: ProjectVisibility },
	) =>
		projectsAs(creatorId).create({
			workspace: inWorkspace,
			leadBotId: inWorkspace === workspaceId ? leadId : otherLeadId,
			...input,
		});
	const visibleTo = (memberId: string, inWorkspace = workspaceId) =>
		projectsAs(memberId).list({ workspace: inWorkspace });
	/** The ids of the projects `memberId` is listed, with whether they are in each. */
	const listedTo = async (memberId: string, inWorkspace = workspaceId) =>
		(await visibleTo(memberId, inWorkspace)).map(({ id, isMember }) => ({ id, isMember }));
	/** The bots operations these cases make, change and delete bots with, called for `memberId` signed in. */
	const botsAs = (memberId: string) => ({
		create: async ({ workspace, bot }: { workspace: string; bot: NewBot }) =>
			createReadyBot(callOperation, await signIn(memberId), { workspace, ...bot }),
		remove: async (input: InputOf<"bots.remove">) =>
			callOperation(await signIn(memberId), "bots.remove", input),
	});
	/** A Shared bot unless its creator chooses Personal. */
	const aBot = async (creatorId: string, name: string, visibility?: "public" | "personal") =>
		botsAs(creatorId).create({
			workspace: workspaceId,
			bot: { name, model: "test-model", visibility },
		});
	const membersOf = (projectId: string) => projectsAs(adminId).members({ projectId });

	beforeEach(async () => {
		// A fresh workspace per test rather than a truncate, so these can run
		// against a database that has the dev seed in it.
		const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

		const {
			workspace: made,
			members: { ada, sam, kim, lee },
		} = await createWorkspaceFixture(
			{ name: `Test ${stamp}`, slug: `test-${stamp}` },
			{
				ada: { name: "Ada", email: `ada-${stamp}@example.com`, role: "admin" },
				sam: { name: "Sam", email: `sam-${stamp}@example.com`, role: "editor" },
				kim: { name: "Kim", email: `kim-${stamp}@example.com` },
				lee: { name: "Lee", email: `lee-${stamp}@example.com`, role: "viewer" },
			},
		);
		const other = await createTestWorkspace({ name: `Other ${stamp}`, slug: `other-${stamp}` });
		workspaceId = made.id;
		otherWorkspaceId = other.id;
		adminId = ada.id;
		editorId = sam.id;
		outsiderId = kim.id;
		viewerId = lee.id;
		await addTestMemberships(
			{ workspaceId: otherWorkspaceId, userId: adminId, role: "admin" },
			{ workspaceId: otherWorkspaceId, userId: outsiderId, role: "editor" },
		);

		const leads = await onDatabase((db) =>
			db
				.insert(bot)
				.values(
					[workspaceId, otherWorkspaceId].map((inWorkspace) => ({
						workspaceId: inWorkspace,
						name: "Lead",
						handle: "lead",
						color: "green" as const,
						eyes: "pill" as const,
						createdById: adminId,
					})),
				)
				.returning(),
		);
		await onDatabase((db) =>
			db.insert(botManager).values(
				leads.map((lead) => ({
					workspaceId: lead.workspaceId,
					botId: lead.id,
					memberId: adminId,
				})),
			),
		);
		const [lead, otherLead] = leads;
		if (!lead || !otherLead) {
			throw new Error("could not create the test leads");
		}
		leadId = lead.id;
		otherLeadId = otherLead.id;

		// The model the cases make bots on.
		await seedModelProvider(workspaceId, { models: [{ modelId: "test-model" }] });
	});

	it("keeps pin order across sessions, private to the membership that pinned the project", async () => {
		const { id: projectId } = await create(adminId, {
			name: "Roadmap",
			slug: "roadmap",
			visibility: "public",
		});
		const pin = { projectId, pinned: true };
		const member = projectsAs(editorId);
		const pinPosition = async (memberId: string) =>
			(await visibleTo(memberId)).find((project) => project.id === projectId)?.pinPosition;

		await expect(member.setPinned(pin)).rejects.toThrow(ResourceHidden);
		await member.join({ projectId });
		await member.setPinned(pin);
		const firstPin = await pinPosition(editorId);
		expect(firstPin).toBe(0);
		expect(await pinPosition(adminId)).toBeUndefined();
		await member.setPinned(pin);
		expect(await pinPosition(editorId)).toBe(firstPin);

		await member.setPinned({ projectId, pinned: false });
		expect(await pinPosition(editorId)).toBeUndefined();
		await member.setPinned(pin);
		await member.leave({ projectId });
		await member.join({ projectId });
		expect(await pinPosition(editorId)).toBeUndefined();
	});

	it("orders project and bot pins together, privately per workspace member, even after a stale drop", async () => {
		const first = await create(adminId, { name: "First", slug: "first" });
		const last = await create(adminId, { name: "Last", slug: "last" });
		const admin = await signIn(adminId);
		const workspace = workspaceId;
		const projectPin = { kind: "project" as const, id: first.id };
		const botPin = { kind: "bot" as const, id: leadId };
		const order = async () => {
			const anotherSession = await signIn(adminId);
			const projects = await callOperation(anotherSession, "projects.list", { workspace });
			const bots = await callOperation(anotherSession, "bots.list", { workspace });
			return [...projects, ...bots]
				.filter((item) => item.pinPosition !== undefined)
				.sort((a, b) => (a.pinPosition ?? 0) - (b.pinPosition ?? 0))
				.map(({ id }) => id);
		};

		await projectsAs(adminId).setPinned({ projectId: first.id, pinned: true });
		await callOperation(admin, "bots.pin", { botId: leadId });
		await projectsAs(adminId).setPinned({ projectId: last.id, pinned: true });
		await callOperation(admin, "bots.pin", { botId: leadId });
		expect(await order()).toEqual([first.id, leadId, last.id]);

		const move = { workspace, pin: botPin, before: projectPin };
		await callOperation(await signIn(editorId), "workspaces.movePin", move);
		await callOperation(admin, "workspaces.movePin", { ...move, workspace: otherWorkspaceId });
		expect(await order()).toEqual([first.id, leadId, last.id]);
		await callOperation(admin, "workspaces.movePin", move);
		expect(await order()).toEqual([leadId, first.id, last.id]);
		await callOperation(admin, "workspaces.movePin", { workspace, pin: projectPin, before: null });
		expect(await order()).toEqual([leadId, last.id, first.id]);

		await callOperation(admin, "bots.unpin", { botId: leadId });
		await callOperation(admin, "workspaces.movePin", move);
		await callOperation(admin, "workspaces.movePin", {
			workspace,
			pin: projectPin,
			before: botPin,
		});
		expect(await order()).toEqual([last.id, first.id]);
		await callOperation(admin, "bots.pin", { botId: leadId });
		expect(await order()).toEqual([last.id, first.id, leadId]);
	});

	it("assigns distinct positions to concurrent pins from two sessions", async () => {
		const { id: projectId } = await create(adminId, { name: "Release", slug: "release" });
		const otherSession = await signIn(adminId);
		const [, pinned] = await Promise.all([
			projectsAs(adminId).setPinned({ projectId, pinned: true }),
			callOperation(otherSession, "bots.pin", { botId: leadId }),
		]);
		const listed = (await visibleTo(adminId)).find((item) => item.id === projectId);
		expect([listed?.pinPosition, pinned.pinPosition].sort()).toEqual([0, 1]);
	});

	describe("creating", () => {
		it("derives its address from its name when none is given, and refuses a name that has none", async () => {
			const made = await projectsAs(editorId).create({
				workspace: workspaceId,
				name: "Sales Team",
				leadBotId: leadId,
			});

			expect(made.slug).toBe("sales-team");
			await expect(
				projectsAs(editorId).create({
					workspace: workspaceId,
					name: "!!!",
					leadBotId: leadId,
				}),
			).rejects.toBeInstanceOf(UnusableProjectName);
		});

		it("refuses a name or description longer than the API allows, from any caller", async () => {
			const tooLong = (length: number) => "a".repeat(length + 1);
			for (const details of [
				{ name: tooLong(PROJECT_NAME_MAX_LENGTH) },
				{ name: "Launch", description: tooLong(PROJECT_DESCRIPTION_MAX_LENGTH) },
			]) {
				await expect(
					projectsAs(editorId).create({
						workspace: workspaceId,
						leadBotId: leadId,
						...details,
					}),
				).rejects.toThrow("projects.create was called with an input its contract refuses");
			}
			expect(await listedTo(editorId)).toEqual([]);
		});

		it("puts the creator in the project, and lists a public one to everybody to join", async () => {
			const made = await create(editorId, { name: "Suga", slug: "suga" });

			expect(made).toMatchObject({
				visibility: "public",
				isMember: true,
				permissions: { manageMembers: true, leave: false },
			});
			expect(await listedTo(editorId)).toEqual([{ id: made.id, isMember: true }]);
			expect(await visibleTo(viewerId)).toMatchObject([
				{
					id: made.id,
					isMember: false,
					permissions: { join: true, leave: false, resources: { readHistory: false } },
				},
			]);
		});

		it("shows the default bot and headcounts only to the members of a project it lists", async () => {
			const made = await create(editorId, { name: "Suga", slug: "suga" });
			const helper = await aBot(adminId, "Triage");
			await projectsAs(editorId).addBot({ projectId: made.id, botId: helper.id });

			// The creator is the only project member. Both bots are counted separately.
			expect(await visibleTo(editorId)).toEqual([
				expect.objectContaining({ id: made.id, leadBotId: leadId, memberCount: 1, botCount: 2 }),
			]);
			// Somebody who may only join it is not told who is in it.
			const [listed] = await visibleTo(viewerId);
			expect(listed).toMatchObject({ id: made.id, leadBotId: null });
			expect(listed).not.toHaveProperty("memberCount");
			expect(listed).not.toHaveProperty("botCount");
		});

		it("lists a private project only to the members in it", async () => {
			const made = await create(editorId, { name: "Suga", slug: "suga", visibility: "private" });

			expect(await listedTo(editorId)).toEqual([{ id: made.id, isMember: true }]);
			expect(await listedTo(adminId)).toEqual([]);
			expect(await visibleTo(viewerId)).toEqual([]);
		});

		it("refuses a slug already used in the same workspace", async () => {
			await create(adminId, { name: "Suga", slug: "suga" });

			await expect(create(adminId, { name: "Suga again", slug: "suga" })).rejects.toThrow(
				ProjectStore.ProjectSlugTaken,
			);
		});

		it("allows the same slug in another workspace", async () => {
			await create(adminId, { name: "General", slug: "general" });

			await expect(
				createIn(otherWorkspaceId, adminId, { name: "General", slug: "general" }),
			).resolves.toMatchObject({ slug: "general" });
		});

		it("gives a project with no colour chosen one no other project in the workspace has yet", async () => {
			await create(adminId, { name: "Suga", slug: "suga", color: "green" });
			await create(adminId, { name: "Sales", slug: "sales", color: "plum" });

			const made = await create(adminId, { name: "Ops", slug: "ops" });

			expect(made.color).toBe("blue");
		});
	});

	describe("membership", () => {
		it("names its members as the members reaching it", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });
			await projectsAs(adminId).addMember({ projectId: made.id, memberId: editorId });

			const members = await projectsAs(editorId).membersReaching({ projectId: made.id });

			expect(members.map(({ name, handle }) => ({ name, handle }))).toEqual([
				{ name: "Ada", handle: "ada" },
				{ name: "Sam", handle: "sam" },
			]);
		});

		it("rejects a cross-workspace membership at the database boundary", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });

			await expect(
				onDatabase((db) =>
					db
						.insert(projectMember)
						.values({ workspaceId, projectId: made.id, memberId: outsiderId }),
				),
			).rejects.toThrow();
		});

		it("takes somebody out of their projects when they leave the workspace, and does not put them back", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga", visibility: "private" });
			await projectsAs(adminId).addMember({ projectId: made.id, memberId: editorId });

			await onDatabase((db) =>
				db
					.delete(membership)
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, editorId))),
			);
			await addTestMemberships({ workspaceId, userId: editorId, role: "editor" });

			expect(await visibleTo(editorId)).toEqual([]);
			expect((await membersOf(made.id)).map(({ memberId }) => memberId)).not.toContain(editorId);
			await expect(projectsAs(editorId).members({ projectId: made.id })).rejects.toThrow(
				ResourceHidden,
			);
		});
	});

	describe("joining and inviting", () => {
		it("lets anybody in the workspace join a public project, once", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });

			expect(await projectsAs(viewerId).join({ projectId: made.id })).toMatchObject({
				isMember: true,
				permissions: { join: false, leave: true },
			});
			await projectsAs(viewerId).join({ projectId: made.id });

			expect((await membersOf(made.id)).map(({ memberId }) => memberId).toSorted()).toEqual(
				[adminId, viewerId].toSorted(),
			);
		});

		it("does not let anybody join a private project, and hides it from them", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga", visibility: "private" });

			await expect(projectsAs(editorId).join({ projectId: made.id })).rejects.toThrow(
				ResourceHidden,
			);
			await expect(projectsAs(outsiderId).join({ projectId: made.id })).rejects.toThrow(
				ResourceHidden,
			);
		});

		it("lets somebody join a project they are joining at the same time, once", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });
			// The other join, which has found them not yet in it and added them.
			const otherJoin = holdTransaction(
				query((db) =>
					db.insert(projectMember).values({ workspaceId, projectId: made.id, memberId: editorId }),
				),
			);
			await otherJoin.held;

			const joining = projectsAs(editorId).join({ projectId: made.id });
			await waitUntilWaitingOnLocks(1);
			await otherJoin.release();

			await expect(joining).resolves.toMatchObject({ id: made.id });
			expect((await membersOf(made.id)).map(({ memberId }) => memberId).toSorted()).toEqual(
				[adminId, editorId].toSorted(),
			);
		});

		it("does not let somebody join a project made private as they join it", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });
			const hiding = holdTransaction(
				Effect.flatMap(ProjectStore.Service, (projects) =>
					projects.update(workspaceId, made.id, { visibility: "private" }),
				).pipe(Effect.provide(ProjectStore.layer)),
			);
			await hiding.held;

			const joining = projectsAs(editorId).join({ projectId: made.id });
			await waitUntilWaitingOnLocks(1);
			await hiding.release();

			await expect(joining).rejects.toThrow(ResourceHidden);
			expect((await membersOf(made.id)).map(({ memberId }) => memberId)).toEqual([adminId]);
		});

		it("lets a Manager add and remove an Admin as a Contributor in a Private project", async () => {
			const { id: projectId } = await create(editorId, {
				name: "Finance",
				slug: "finance",
				visibility: "private",
			});
			const manager = projectsAs(editorId);
			const admin = projectsAs(adminId);
			await expect(admin.members({ projectId })).rejects.toThrow(ResourceHidden);
			await manager.addMember({ projectId, memberId: adminId });
			expect(await admin.members({ projectId })).toMatchObject([
				{ name: "Ada", role: "contributor", removable: true },
				{ name: "Sam", role: "manager", removable: false },
			]);
			await expect(admin.update({ projectId, changes: { name: "Ours" } })).rejects.toThrow(
				ActionForbidden,
			);
			await expect(admin.addMember({ projectId, memberId: viewerId })).rejects.toThrow(
				ActionForbidden,
			);
			await expect(
				admin.changeRole({ projectId, memberId: adminId, role: "manager" }),
			).rejects.toThrow(ActionForbidden);
			await manager.removeMember({ projectId, memberId: adminId });
			await expect(admin.members({ projectId })).rejects.toThrow(ResourceHidden);
		});

		it("records only real role changes and preserves a Manager on repeated adds and joins", async () => {
			const { id: projectId } = await create(editorId, { name: "Finance", slug: "finance" });
			const manager = projectsAs(editorId);
			const target = { projectId, memberId: adminId };
			await manager.addMember(target);
			await manager.changeRole({ ...target, role: "manager" });
			await manager.changeRole({ ...target, role: "manager" });
			await manager.addMember(target);
			const joined = await projectsAs(adminId).join({ projectId });
			expect(joined.permissions).toMatchObject({ manageMembers: true, leave: true });
			await projectsAs(adminId).removeMember({ projectId, memberId: editorId });
			await expect(
				projectsAs(adminId).changeRole({ ...target, role: "contributor" }),
			).rejects.toThrow(LastProjectManager);
			await expect(projectsAs(adminId).removeMember(target)).rejects.toThrow(LastProjectManager);

			const changes = await onDatabase((db) =>
				db
					.select()
					.from(projectRoleChange)
					.where(eq(projectRoleChange.projectId, projectId))
					.orderBy(projectRoleChange.createdAt),
			);
			expect(changes).toMatchObject([
				{ actorId: editorId, memberId: editorId, previousRole: null, nextRole: "manager" },
				{ actorId: editorId, memberId: adminId, previousRole: null, nextRole: "contributor" },
				{ actorId: editorId, memberId: adminId, previousRole: "contributor", nextRole: "manager" },
				{ actorId: adminId, memberId: editorId, previousRole: "manager", nextRole: null },
			]);
		});

		it("keeps the legacy Viewer limits when changing project roles", async () => {
			const { id: projectId } = await create(editorId, {
				name: "Finance",
				slug: "finance",
				visibility: "private",
			});
			const manager = projectsAs(editorId);
			await manager.addMember({ projectId, memberId: viewerId });
			await expect(
				manager.changeRole({ projectId, memberId: viewerId, role: "manager" }),
			).rejects.toThrow(ProjectManagerIneligible);
			await expect(
				projectsAs(viewerId).removeMember({ projectId, memberId: editorId }),
			).rejects.toThrow(ActionForbidden);
		});

		it("lets a Public Contributor add members and bots without removing them or changing roles", async () => {
			const { id: projectId } = await create(editorId, { name: "Launch", slug: "launch" });
			const admin = projectsAs(adminId);
			const { id: botId } = await aBot(editorId, "Triage");
			const joined = await admin.join({ projectId });
			expect(joined.permissions).toMatchObject({ addMembersAndBots: true, manageMembers: false });
			await admin.addMember({ projectId, memberId: viewerId });
			await admin.addBot({ projectId, botId });
			await expect(admin.removeBot({ projectId, botId })).rejects.toThrow(ActionForbidden);
			await expect(admin.removeMember({ projectId, memberId: viewerId })).rejects.toThrow(
				ActionForbidden,
			);
			await expect(
				admin.changeRole({ projectId, memberId: adminId, role: "manager" }),
			).rejects.toThrow(ActionForbidden);
			await admin.leave({ projectId });
			await expect(admin.members({ projectId })).rejects.toThrow(ResourceHidden);
		});
	});

	describe("bots", () => {
		it("lists each bot as pinned for whoever pinned it", async () => {
			const made = await create(editorId, { name: "Suga", slug: "suga" });
			const bot = await aBot(editorId, "Triage");
			await projectsAs(editorId).addBot({ projectId: made.id, botId: bot.id });
			await callOperation(await signIn(editorId), "bots.pin", { botId: bot.id });

			const pinnedFor = async (memberId: string) =>
				(await projectsAs(memberId).bots({ projectId: made.id })).map(({ id, pinned }) => ({
					id,
					pinned,
				}));
			expect(await pinnedFor(editorId)).toEqual([
				{ id: leadId, pinned: false },
				{ id: bot.id, pinned: true },
			]);
			await projectsAs(adminId).join({ projectId: made.id });
			expect(await pinnedFor(adminId)).toEqual([
				{ id: leadId, pinned: false },
				{ id: bot.id, pinned: false },
			]);
		});

		it("refuses a personal bot, even its creator's, and hides one the member doesn't reach", async () => {
			const made = await create(editorId, { name: "Suga", slug: "suga" });
			const own = await aBot(editorId, "Diary", "personal");
			const someoneElses = await aBot(adminId, "Ledger", "personal");

			await expect(
				projectsAs(editorId).addBot({ projectId: made.id, botId: own.id }),
			).rejects.toBeInstanceOf(ProjectStore.PersonalBotInProject);
			await expect(
				projectsAs(editorId).addBot({ projectId: made.id, botId: someoneElses.id }),
			).rejects.toThrow(ResourceHidden);
			expect((await projectsAs(editorId).bots({ projectId: made.id })).map(({ id }) => id)).toEqual(
				[leadId],
			);
		});

		it("does not let a viewer add a bot", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });
			const bot = await aBot(adminId, "Triage");
			await projectsAs(adminId).addMember({ projectId: made.id, memberId: viewerId });

			await expect(
				projectsAs(viewerId).addBot({ projectId: made.id, botId: bot.id }),
			).rejects.toThrow(ActionForbidden);
		});
	});

	describe("renaming", () => {
		it("refuses a slug another project in the workspace holds", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });
			await create(adminId, { name: "Sales", slug: "sales" });

			await expect(repository.update(workspaceId, made.id, { slug: "sales" })).rejects.toThrow(
				ProjectStore.ProjectSlugTaken,
			);
		});

		it("says the project is gone, not that its slug is taken", async () => {
			// Renaming a project somebody else deleted in between.
			const made = await create(adminId, { name: "Suga", slug: "suga" });
			await repository.remove(workspaceId, made.id);

			await expect(repository.update(workspaceId, made.id, { name: "Platform" })).rejects.toThrow(
				ProjectStore.ProjectGone,
			);
		});
	});

	describe("project reach and permissions", () => {
		it("keeps a project Manager's role when their workspace role changes", async () => {
			const made = await create(adminId, { name: "Sales", slug: "sales" });

			await onDatabase((db) =>
				db
					.update(membership)
					.set({ role: "editor" })
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, adminId))),
			);

			await expect(
				projectsAs(adminId).update({ projectId: made.id, changes: { name: "Sales team" } }),
			).resolves.toMatchObject({ name: "Sales team", permissions: { leave: false } });
			await expect(projectsAs(adminId).leave({ projectId: made.id })).rejects.toThrow(
				LastProjectManager,
			);
		});

		it("refuses new writes after a member loses reach", async () => {
			const diary = await seedBot(workspaceId, {
				visibility: "private",
				members: [editorId, viewerId],
			});
			const closed = await create(adminId, {
				name: "Closed",
				slug: "closed",
				visibility: "private",
			});
			await projectsAs(adminId).addMember({ projectId: closed.id, memberId: viewerId });
			const chatId = await seedProjectChat(workspaceId, closed.id, adminId);
			const viewer = await signIn(viewerId);
			await onDatabase((db) =>
				db
					.delete(botMember)
					.where(and(eq(botMember.botId, diary.id), eq(botMember.memberId, viewerId))),
			);
			await projectsAs(adminId).removeMember({ projectId: closed.id, memberId: viewerId });

			const calls = [
				callOperation(viewer, "bots.pin", { botId: diary.id }),
				callOperation(viewer, "chats.send", {
					chatId,
					message: "Sent as I leave",
					retryKey: crypto.randomUUID(),
				}),
			];

			for (const outcome of await Promise.allSettled(calls)) {
				expect(outcome).toMatchObject({ status: "rejected", reason: expect.any(ResourceHidden) });
			}
			const sent = await onDatabase((db) =>
				db.select({ id: message.id }).from(message).where(eq(message.chatId, chatId)),
			);
			expect(sent).toEqual([]);
			const pinned = await onDatabase((db) =>
				db
					.select({ botId: pinnedBot.botId })
					.from(pinnedBot)
					.where(and(eq(pinnedBot.botId, diary.id), eq(pinnedBot.memberId, viewerId))),
			);
			expect(pinned).toEqual([]);
		});

		it("lists an administrator of two workspaces only the projects of the one asked about", async () => {
			const here = await create(adminId, { name: "Sales", slug: "sales" });
			await createIn(otherWorkspaceId, adminId, {
				name: "Sales",
				slug: "sales",
				visibility: "private",
			});

			expect(await visibleTo(adminId)).toEqual([expect.objectContaining({ id: here.id })]);
		});

		it("answers no to a workspace that isn't there, and never looks up a project id that isn't a uuid", async () => {
			await expect(visibleTo(adminId, "nonsense")).rejects.toThrow(ResourceHidden);
			await expect(projectsAs(adminId).members({ projectId: "nonsense" })).rejects.toThrow(
				"projects.listMembers was called with an input its contract refuses",
			);
		});
	});

	describe("refusals, decided in the administration", () => {
		it("refuses a command to somebody who may not make it, whoever called it", async () => {
			// No route and no middleware in front: this is what a new entrypoint
			// that forgot to check would reach.
			const made = await create(adminId, { name: "Sales", slug: "sales" });
			await projectsAs(adminId).addMember({ projectId: made.id, memberId: editorId });

			await expect(projectsAs(editorId).remove({ projectId: made.id })).rejects.toThrow(
				ActionForbidden,
			);
			await expect(
				projectsAs(editorId).update({ projectId: made.id, changes: { name: "Ours" } }),
			).rejects.toThrow(ActionForbidden);
			await expect(create(viewerId, { name: "Mine", slug: "mine" })).rejects.toThrow(
				ActionForbidden,
			);
			expect(await listedTo(viewerId)).toEqual([{ id: made.id, isMember: false }]);
		});

		it("hides a project from somebody who is not in it, whatever they asked", async () => {
			const made = await create(adminId, { name: "Sales", slug: "sales", visibility: "private" });

			await expect(
				projectsAs(editorId).update({ projectId: made.id, changes: { name: "Ours" } }),
			).rejects.toThrow(ResourceHidden);
			await expect(projectsAs(outsiderId).members({ projectId: made.id })).rejects.toThrow(
				ResourceHidden,
			);
			await expect(visibleTo(outsiderId)).rejects.toThrow(ResourceHidden);
		});
	});

	describe("default bots", () => {
		it("accepts an initial Shared bot but refuses a Personal one", async () => {
			const made = await create(editorId, { name: "Suga", slug: "suga" });
			expect(made.leadBotId).toBe(leadId);
			expect((await projectsAs(editorId).bots({ projectId: made.id })).map(({ id }) => id)).toEqual(
				[leadId],
			);

			const diary = await aBot(editorId, "Diary", "personal");
			await expect(
				projectsAs(editorId).create({
					workspace: workspaceId,
					name: "Mine",
					slug: "mine",
					leadBotId: diary.id,
				}),
			).rejects.toBeInstanceOf(ProjectStore.PersonalBotInProject);
			expect((await listedTo(editorId)).map(({ id }) => id)).toEqual([made.id]);
		});

		it("keeps member chat available without a default and lets members mention a remaining bot", async () => {
			const manager = projectsAs(editorId);
			const { id: projectId } = await manager.create({ workspace: workspaceId, name: "Support" });
			const principal = await signIn(editorId);
			const start = async (message: string) => {
				const { chat } = await callOperation(principal, "chats.startProjectChat", {
					projectId,
					retryKey: crypto.randomUUID(),
					message,
				});
				return runOnDatabase(runningTurns(chat.id));
			};
			expect(await start("Hello team")).toEqual([]);
			const scout = await aBot(adminId, "Scout");
			await manager.addBot({ projectId, botId: leadId });
			await manager.addBot({ projectId, botId: scout.id });
			await botsAs(adminId).remove({ botId: leadId });
			expect(await start("Another update")).toEqual([]);
			expect(await start(`@${scout.handle} Can you help?`)).toMatchObject([
				{ request: { botId: scout.id } },
			]);
		});

		it("starts empty, uses its first bot and records only changes to access", async () => {
			const manager = projectsAs(editorId);
			const made = await manager.create({ workspace: workspaceId, name: "Launch" });
			expect(made.leadBotId).toBeNull();
			const change = { projectId: made.id, botId: leadId };
			await manager.addBot(change);
			await manager.addBot(change);
			expect(await visibleTo(editorId)).toMatchObject([{ leadBotId: leadId }]);
			await manager.removeBot(change);
			await manager.removeBot(change);
			expect(await visibleTo(editorId)).toMatchObject([{ leadBotId: null }]);
			expect(await manager.bots({ projectId: made.id })).toEqual([]);
			const changes = await onDatabase((db) =>
				db
					.select()
					.from(projectBotChange)
					.where(eq(projectBotChange.projectId, made.id))
					.orderBy(projectBotChange.id),
			);
			expect(changes).toMatchObject(
				[true, false].map((added) => ({ ...change, actorId: editorId, added })),
			);
		});

		it("requires a Manager to choose a listed replacement before removing the default", async () => {
			const manager = projectsAs(adminId);
			const { id: projectId } = await create(adminId, { name: "Sales", slug: "sales" });
			const { id: botId } = await aBot(editorId, "Triage");
			const choice = { projectId, changes: { leadBotId: botId } };
			await expect(manager.update(choice)).rejects.toThrow(ResourceHidden);
			await manager.addBot({ projectId, botId });
			await expect(manager.removeBot({ projectId, botId: leadId })).rejects.toThrow(LeadsProjects);
			await projectsAs(editorId).join({ projectId });
			await expect(projectsAs(editorId).update(choice)).rejects.toThrow(ActionForbidden);
			await manager.update(choice);
			await manager.removeBot({ projectId, botId: leadId });
			expect(await visibleTo(adminId)).toMatchObject([{ leadBotId: botId }]);
		});

		it("leaves a Private project without a default when the bot is deleted elsewhere", async () => {
			const manager = projectsAs(adminId);
			const { id: botId } = await aBot(editorId, "Triage");
			const { id: projectId } = await manager.create({
				workspace: workspaceId,
				name: "Finance",
				visibility: "private",
				leadBotId: botId,
			});
			await manager.addBot({ projectId, botId: leadId });
			expect(await visibleTo(editorId)).toEqual([]);
			await botsAs(editorId).remove({ botId });
			const other = await aBot(adminId, "Scout");
			await manager.addBot({ projectId, botId: other.id });
			expect(await visibleTo(adminId)).toMatchObject([{ leadBotId: null, botCount: 2 }]);
			expect(await visibleTo(editorId)).toEqual([]);
			const changes = await onDatabase((db) =>
				db
					.select()
					.from(projectBotChange)
					.where(eq(projectBotChange.botId, botId))
					.orderBy(projectBotChange.id),
			);
			expect(changes).toMatchObject([
				{ projectId, actorId: adminId, added: true },
				{ projectId, actorId: editorId, added: false },
			]);
		});
	});

	it("keeps restricted bots in existing projects without letting them join new ones", async () => {
		const { id: botId } = await seedBot(workspaceId, {
			createdById: adminId,
			visibility: "private",
			members: [adminId],
		});
		const { id: projectId } = await create(editorId, {
			name: "Finance",
			slug: "finance",
			visibility: "private",
		});
		const manager = projectsAs(editorId);
		await expect(
			projectsAs(adminId).create({ workspace: workspaceId, name: "Another", leadBotId: botId }),
		).rejects.toBeInstanceOf(ProjectStore.BotNotPublic);
		const choose = (leadBotId: string) => manager.update({ projectId, changes: { leadBotId } });
		await expect(choose(botId)).rejects.toBeInstanceOf(ResourceHidden);

		await onDatabase((db) => db.insert(projectBot).values({ workspaceId, projectId, botId }));
		expect((await choose(botId)).leadBotId).toBe(botId);
		const listed = async () => (await manager.bots({ projectId })).find((bot) => bot.id === botId);
		expect(await listed()).toHaveProperty("model", null);
		await onDatabase((db) => db.update(bot).set({ model: "test-model" }).where(eq(bot.id, botId)));
		const configured = await listed();
		expect(configured).not.toHaveProperty("model");
		expect(configured).not.toHaveProperty("instructions");
		await choose(leadId);
		const open = () => manager.update({ projectId, changes: { visibility: "public" } });
		await expect(open()).rejects.toBeInstanceOf(ProjectStore.ProjectHasPrivateBots);
		await manager.removeBot({ projectId, botId });
		expect((await open()).visibility).toBe("public");
	});

	describe("a bot's default project", () => {
		/** The default project of `botId`, which the bot was made with. */
		const defaultProjectOf = async (botId: string) => {
			const [row] = await onDatabase((db) =>
				db.select().from(project).where(eq(project.defaultOfBotId, botId)),
			);
			if (!row) throw new Error(`Bot ${botId} has no default project`);
			return row;
		};

		it("keeps a Personal bot’s original chat and computer private after deletion", async () => {
			const diary = await aBot(editorId, "Diary", "personal");
			const own = await defaultProjectOf(diary.id);
			const chatId = await seedProjectChat(workspaceId, own.id, editorId);
			await seedMessage(chatId, { bot: diary.id });
			await seedComputer(workspaceId, own.id);
			await botsAs(editorId).remove({ botId: diary.id });
			const read = async (member: string) =>
				callOperation(await signIn(member), "chats.get", { chatId, limit: 1 });
			expect((await read(editorId)).messages[0]?.author).toMatchObject({
				name: "Diary",
				deleted: true,
			});
			await expect(read(adminId)).rejects.toThrow(ResourceHidden);
			expect(
				await onDatabase((db) =>
					db.select({ id: computer.id }).from(computer).where(eq(computer.projectId, own.id)),
				),
			).toHaveLength(1);
		});

		it("is never listed, and is reached by whoever reaches its bot", async () => {
			const diary = await aBot(editorId, "Diary", "personal");
			const triage = await aBot(adminId, "Triage");
			const diaryOwn = await defaultProjectOf(diary.id);
			const triageOwn = await defaultProjectOf(triage.id);

			for (const memberId of [adminId, editorId, viewerId]) {
				const listed = (await listedTo(memberId)).map(({ id }) => id);
				expect(listed).not.toContain(diaryOwn.id);
				expect(listed).not.toContain(triageOwn.id);
			}
			for (const memberId of [adminId, editorId, viewerId]) {
				await expect(projectsAs(memberId).bots({ projectId: triageOwn.id })).resolves.toEqual([
					expect.objectContaining({ id: triage.id }),
				]);
			}
			await expect(projectsAs(editorId).bots({ projectId: diaryOwn.id })).resolves.toEqual([
				expect.objectContaining({ id: diary.id }),
			]);
			await expect(projectsAs(adminId).bots({ projectId: diaryOwn.id })).rejects.toThrow(
				ResourceHidden,
			);
			await expect(projectsAs(outsiderId).bots({ projectId: triageOwn.id })).rejects.toThrow(
				ResourceHidden,
			);
		});

		it("names as the members reaching it whoever reaches its bot, though it has no members", async () => {
			const diary = await aBot(editorId, "Diary", "personal");
			const triage = await aBot(adminId, "Triage");
			const membersReaching = async (botId: string) =>
				(
					await projectsAs(editorId).membersReaching({
						projectId: (await defaultProjectOf(botId)).id,
					})
				).map(({ name }) => name);

			expect(await membersReaching(triage.id)).toEqual(["Ada", "Lee", "Sam"]);
			expect(await membersReaching(diary.id)).toEqual(["Sam"]);
		});

		it("is never joined, left, staffed, changed or deleted on its own", async () => {
			const triage = await aBot(adminId, "Triage");
			const other = await aBot(adminId, "Other");
			const own = await defaultProjectOf(triage.id);
			const projectId = own.id;

			for (const memberId of [adminId, editorId]) {
				const as = projectsAs(memberId);
				await expect(as.join({ projectId })).rejects.toThrow(ResourceHidden);
				await expect(as.leave({ projectId })).rejects.toThrow(ActionForbidden);
				await expect(as.addMember({ projectId, memberId: viewerId })).rejects.toThrow(
					ActionForbidden,
				);
				await expect(as.addBot({ projectId, botId: other.id })).rejects.toThrow(ActionForbidden);
				await expect(as.removeBot({ projectId, botId: triage.id })).rejects.toThrow(
					ActionForbidden,
				);
				await expect(as.update({ projectId, changes: { name: "Mine" } })).rejects.toThrow(
					ActionForbidden,
				);
				await expect(as.remove({ projectId })).rejects.toThrow(ActionForbidden);
			}
			const members = await onDatabase((db) =>
				db
					.select()
					.from(projectMember)
					.innerJoin(project, eq(project.id, projectMember.projectId))
					.where(and(eq(project.workspaceId, workspaceId), isNotNull(project.defaultOfBotId))),
			);
			expect(members).toEqual([]);
		});
	});

	describe("deleting while a first computer is recorded", () => {
		/** Records a first computer for the project, made by a new provider. */
		const recordingFirstComputerOf = async (projectId: string) => {
			const [provider] = await onDatabase((db) =>
				db
					.insert(computerProvider)
					.values({
						workspaceId,
						settings: {
							builtIn: "opensandbox",
							serverUrl: "http://computers.test",
							image: "debian",
						},
						enabled: true,
					})
					.returning(),
			);
			if (!provider) throw new Error("could not create the test computer provider");
			return recordingFirstComputer({ workspaceId, projectId, computerProviderId: provider.id });
		};
		const computersOf = (projectId: string) =>
			onDatabase((db) =>
				db.select({ id: computer.id }).from(computer).where(eq(computer.projectId, projectId)),
			);

		// The recording transaction commits before the waiting deletion can read.
		// With no provider available to remove the computer, both records must stay.
		it("keeps the project, and its computer's record", async () => {
			const made = await create(adminId, { name: "Suga", slug: "suga" });
			const recording = await recordingFirstComputerOf(made.id);

			const removing = projectsAs(adminId).remove({ projectId: made.id });
			await waitUntilWaitingOnLocks(1);
			await recording.release();

			await expect(removing).rejects.toBeInstanceOf(ComputerUnavailable);
			expect(await computersOf(made.id)).toHaveLength(1);
			expect(
				await onDatabase((db) =>
					db.select({ id: project.id }).from(project).where(eq(project.id, made.id)),
				),
			).toEqual([{ id: made.id }]);
		});
	});
});
