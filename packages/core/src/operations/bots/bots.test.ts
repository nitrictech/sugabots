import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	addMembership,
	seedAutomation,
	seedBot,
	seedConnector,
	seedMember,
	seedMessage,
	seedModelProvider,
	seedProject,
	seedProjectChat,
	unique,
} from "../../authentication/seed.test-support.ts";
import { lockTriggers } from "../../chats/automations/automation.ts";
import { bot, project } from "../../database/schema.ts";
import { closeDatabase, holdTransaction, onDatabase } from "../../database/testing.ts";
import type { Principal } from "../../principal.ts";
import {
	authenticators,
	buildWorld,
	everyKindOfPrincipal,
	principals,
	type World,
} from "../../proofs/world.test-support.ts";
import {
	type CallOperation,
	createReadyBot,
	operationOutcome,
	servedOperations,
} from "../testing.ts";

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

	it("publishes only the reviewed draft and keeps the setup chat and files private", async () => {
		const draft = await call(who.ed, "bots.create", {
			workspace: a.workspace,
			name: unique(),
			model: null,
		});
		const botId = draft.id;
		expect(draft).toMatchObject({
			visibility: "draft",
			model: null,
			permissions: { update: true },
		});
		expect(await call(who.ed, "chats.startInterview", { botId })).toBeNull();
		const changes = {
			draftAction: "approveAndPublish",
			description: "Plans trips.",
			instructions: "Ask about the budget.",
		} as const;
		expect(await operationOutcome(call, who.admin, "bots.update", { botId, changes })).toBe(
			"ResourceHidden",
		);
		expect(
			await operationOutcome(call, who.ed, "bots.update", {
				botId,
				changes: { draftAction: "approveAndPublish" },
			}),
		).toBe("ActionForbidden");
		expect(
			await operationOutcome(call, who.ed, "bots.update", { botId: a.personal.id, changes }),
		).toBe("ActionForbidden");
		await call(who.ed, "bots.update", {
			botId,
			changes: { draftAction: "save", model: OFFERED, description: "Private notes" },
		});
		const setup = await call(who.ed, "chats.startInterview", { botId });
		if (!setup?.projectId) throw new Error("Missing setup chat");
		const file = await call(who.ed, "files.create", {
			projectId: setup.projectId,
			kind: "markdown",
		});
		const listed = async () =>
			(await call(who.erin, "bots.list", { workspace: a.workspace })).find((b) => b.id === botId);
		expect(await listed()).toBeUndefined();
		expect(await operationOutcome(call, who.erin, "bots.open", { botId })).toBe("ResourceHidden");
		expect(
			await operationOutcome(call, who.ed, "projects.addBot", {
				botId,
				projectId: await seedProject(a.workspace, { leadBotId: a.pub.id, managers: [a.ed] }),
			}),
		).toBe("BotNotPublic");

		await call(who.ed, "bots.update", { botId, changes });
		expect(
			await operationOutcome(call, who.ed, "bots.update", {
				botId,
				changes: { draftAction: "save", instructions: "Private draft from another tab" },
			}),
		).toBe("ActionForbidden");
		expect(await listed()).toMatchObject({
			visibility: "public",
			instructions: changes.instructions,
			description: changes.description,
			permissions: { update: false },
		});
		expect(await call(who.ed, "bots.listManagers", { botId })).toMatchObject([{ memberId: a.ed }]);
		expect(await operationOutcome(call, who.admin, "bots.remove", { botId })).toBe(
			"ActionForbidden",
		);
		expect(await call(who.ed, "bots.open", { botId })).toEqual({ projectId: setup.projectId });
		expect(
			await operationOutcome(call, who.erin, "chats.get", { chatId: setup.id, limit: 1 }),
		).toBe("ResourceHidden");
		expect(await operationOutcome(call, who.erin, "files.get", file)).toBe("ResourceHidden");
	});

	it("lets an Admin delete a draft without seeing its instructions or the creator's work", async () => {
		const workspace = a.workspace;
		const { id: botId } = await call(who.ed, "bots.create", {
			workspace,
			name: unique(),
			model: OFFERED,
			instructions: "Private setup notes",
		});
		const { bots } = await call(who.admin, "workspaces.listAccess", { workspace });
		const draft = bots.find((bot) => bot.id === botId);
		expect(draft).toMatchObject({ visibility: "draft" });
		expect(draft).not.toHaveProperty("instructions");
		expect(await operationOutcome(call, who.admin, "bots.open", { botId })).toBe("ResourceHidden");
		for (const caller of [who.erin, who.adminsAssistant]) {
			expect(await operationOutcome(call, caller, "bots.remove", { botId })).toBe("ResourceHidden");
		}
		const project = await call(who.ed, "bots.open", { botId });
		expect(await operationOutcome(call, who.admin, "connectors.list", project)).toBe(
			"ResourceHidden",
		);
		expect(await operationOutcome(call, who.admin, "automations.list", project)).toBe(
			"ResourceHidden",
		);
		const chatId = await seedProjectChat(workspace, project.projectId, a.ed);
		await call(who.admin, "bots.remove", { botId });
		const history = { chatId, limit: 1 };
		expect(await operationOutcome(call, who.ed, "chats.get", history)).toBe("ok");
		expect(await operationOutcome(call, who.admin, "chats.get", history)).toBe("ResourceHidden");
	});

	it("frees the name and handle after departure and keeps the returning creator's files", async () => {
		const workspace = a.workspace;
		const userId = await seedMember(workspace, "editor");
		const creator = await as.member(userId);
		const config = { workspace, name: "Travel desk", handle: "travel", model: null };
		const draft = await call(creator, "bots.create", config);
		const { projectId } = await call(creator, "bots.open", { botId: draft.id });
		const file = await call(creator, "files.create", { projectId, kind: "markdown" });
		await call(creator, "workspaces.leave", { workspace });
		await call(who.owner, "bots.remove", { botId: draft.id });
		expect(await call(who.ed, "bots.create", config)).toMatchObject({
			name: config.name,
			handle: config.handle,
		});
		await addMembership(workspace, userId, "editor");
		const bots = await call(creator, "bots.list", { workspace });
		expect(bots.find((bot) => bot.id === draft.id)).toMatchObject({
			deleted: true,
			defaultProjectId: projectId,
		});
		expect(await operationOutcome(call, creator, "files.get", file)).toBe("ok");
		expect(await operationOutcome(call, who.ed, "files.get", file)).toBe("ResourceHidden");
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

	it("keeps private work separate from project replies and a new bot with the same name", async () => {
		const config = { workspace: a.workspace, name: "Fig", model: OFFERED };
		const { id: botId } = await createReadyBot(call, who.ed, config);
		const personal = await call(who.erin, "bots.open", { botId });
		const file = await call(who.erin, "files.create", { ...personal, kind: "markdown" });
		const finance = await seedProject(a.workspace, { leadBotId: botId, managers: [a.admin] });
		const chatId = await seedProjectChat(a.workspace, finance, a.admin);
		await seedMessage(chatId, { bot: botId });
		await call(who.ed, "bots.remove", { botId });

		const archive = (member: Principal) =>
			call(member, "bots.list", { workspace: a.workspace }).then((bots) =>
				bots.find((b) => b.id === botId),
			);
		expect(await archive(who.ed)).toBeUndefined();
		expect(await archive(who.erin)).toMatchObject({
			deleted: true,
			name: "Fig",
			defaultProjectId: personal.projectId,
			permissions: {
				talk: false,
				update: false,
				delete: false,
				resources: { editFiles: false, deleteFiles: true },
			},
		});
		expect(await operationOutcome(call, who.erin, "files.get", { fileId: file.fileId })).toBe("ok");
		expect(await operationOutcome(call, who.ed, "files.get", { fileId: file.fileId })).toBe(
			"ResourceHidden",
		);
		expect(
			await operationOutcome(call, who.erin, "chats.startProjectChat", {
				...personal,
				message: "hello",
				retryKey: crypto.randomUUID(),
			}),
		).toBe("ActionForbidden");
		const replacement = await createReadyBot(call, who.ed, config);
		expect((await call(who.erin, "bots.open", { botId: replacement.id })).projectId).not.toBe(
			personal.projectId,
		);
		const details = await call(who.admin, "chats.get", { chatId, limit: 5 });
		expect(details.messages[0]?.author).toMatchObject({ id: botId, name: "Fig", deleted: true });
		await call(who.erin, "files.remove", { fileId: file.fileId });
	});

	it("cancels an incoming project run before deletion returns", async () => {
		const { id: botId } = await seedBot(a.workspace, { createdById: a.ed, model: OFFERED });
		const projectId = await seedProject(a.workspace, { leadBotId: botId, managers: [a.admin] });
		const automationId = await seedAutomation(a.workspace, projectId);
		// Hold acceptance inside its own workspace transaction until deletion is waiting on it.
		const triggers = holdTransaction(lockTriggers(automationId));
		await triggers.held;
		const accepting = call(who.admin, "automations.run", {
			projectId,
			automationId,
			requestId: crypto.randomUUID(),
		});
		await triggers.waitForWaiters(1);
		const deleting = call(who.ed, "bots.remove", { botId });
		await triggers.waitForWaiters(2);
		await triggers.release();
		const { chatId } = await accepting;
		await deleting;
		expect(await call(who.admin, "chats.get", { chatId, limit: 1 })).toMatchObject({
			automationRun: { state: "cancelled" },
		});
	});

	it("keeps the creator's work when an Admin deletes a Personal bot and stops its automations", async () => {
		const { id: botId } = await seedBot(a.workspace, {
			createdById: a.ed,
			visibility: "personal",
			model: OFFERED,
		});
		const personal = await call(who.ed, "bots.open", { botId });
		const automationId = await seedAutomation(a.workspace, personal.projectId);
		const start = { ...personal, automationId, requestId: crypto.randomUUID() };
		const { chatId } = await call(who.ed, "automations.run", start);
		await call(who.admin, "bots.remove", { botId });
		expect(await call(who.ed, "chats.get", { chatId, limit: 5 })).toMatchObject({
			automationRun: { state: "cancelled" },
		});
		expect(await operationOutcome(call, who.admin, "chats.get", { chatId, limit: 5 })).toBe(
			"ResourceHidden",
		);
		expect(await call(who.ed, "automations.list", personal)).toMatchObject([
			{ id: automationId, state: "paused" },
		]);
		expect(
			await operationOutcome(call, who.ed, "automations.run", {
				...start,
				requestId: crypto.randomUUID(),
			}),
		).toBe("ActionForbidden");
	});

	it("keeps direct connectors out of projects even for a Manager with the connector ID", async () => {
		const { projectId } = await call(who.erin, "bots.open", { botId: a.pub.id });
		const connectorId = await seedConnector(a.workspace, projectId);
		const shared = { projectId: a.project };
		expect(await call(who.admin, "connectors.listProjectBots", shared)).toEqual([]);
		expect(
			await operationOutcome(call, who.admin, "connectors.setOnInProject", {
				botId: a.pub.id,
				...shared,
				connectorId,
				on: true,
				addressRevision: 1,
			}),
		).toBe("ResourceHidden");
	});

	it("shows computer access only in the member's own direct project", async () => {
		const bot = await seedBot(a.workspace, { createdById: a.ed });
		const open = (who: Principal) => call(who, "bots.open", { botId: bot.id });
		const direct = await open(who.ed);
		await open(who.admin);
		const access = async (who: Principal) =>
			(await call(who, "bots.list", { workspace: a.workspace })).find((row) => row.id === bot.id)
				?.usesComputer;
		for (const granted of [true, false]) {
			await call(who.ed, "projectComputer.setBotAccess", { ...direct, botId: bot.id, granted });
			expect(await access(who.ed)).toBe(granted);
			expect(await access(who.admin)).toBe(false);
		}
	});

	it("targets the creator's direct resources for restriction without exposing their content", async () => {
		const bot = await seedBot(a.workspace, { visibility: "personal", createdById: a.ed });
		const { projectId } = await call(who.ed, "bots.open", { botId: bot.id });
		const connectorId = await seedConnector(a.workspace, projectId);
		const shown = (
			await call(who.admin, "bots.listForRestriction", { workspace: a.workspace })
		).find((row) => row.id === bot.id);
		expect(shown?.defaultProjectId).toBe(projectId);
		expect(await call(who.admin, "connectors.list", { projectId })).toMatchObject([
			{ id: connectorId, restricted: true },
		]);
		expect(
			await operationOutcome(call, who.adminsAssistant, "connectors.list", { projectId }),
		).toBe("ResourceHidden");
		expect(
			await operationOutcome(call, who.admin, "connectors.get", { projectId, connectorId }),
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
		const direct = await call(who.ed, "bots.open", { botId: a.personal.id });
		expect((await list(who.admin)).some(({ id }) => id === a.personal.id)).toBe(false);
		const shown = (
			await call(who.admin, "bots.listForRestriction", { workspace: a.workspace })
		).find(({ id }) => id === a.personal.id);
		expect(shown).toMatchObject({
			id: a.personal.id,
			defaultProjectId: direct.projectId,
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
			pinned: false,
			permissions: { talk: true, update: true, delete: true },
		});
		const renamed = await call(who.vi, "bots.update", {
			botId: personal.id,
			changes: { name: `Renamed ${unique()}`, instructions: "Keep my notes." },
		});
		expect(renamed).toMatchObject({ instructions: "Keep my notes." });
		await call(who.vi, "bots.remove", { botId: personal.id });
		expect(
			await onDatabase((db) => db.select().from(bot).where(eq(bot.id, personal.id))),
		).toMatchObject([{ deleted: true }]);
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
		expect(await operationOutcome(call, who.ed, "bots.open", { botId: deleting.id })).toBe(
			"ResourceHidden",
		);
	});

	it("lets a Viewer delete their own files after an Admin deletes their assistant", async () => {
		const { id: botId } = await seedBot(a.workspace, { assistantOf: a.vi, visibility: "personal" });
		const personal = await call(who.vi, "bots.open", { botId });
		const { fileId } = await call(who.vi, "files.create", { ...personal, kind: "markdown" });
		await call(who.admin, "bots.remove", { botId });
		expect(await operationOutcome(call, who.admin, "files.get", { fileId })).toBe("ResourceHidden");
		expect(await operationOutcome(call, who.admin, "files.remove", { fileId })).toBe(
			"ResourceHidden",
		);
		expect(
			await operationOutcome(call, who.vi, "files.rename", { fileId, title: "New name" }),
		).toBe("ActionForbidden");
		await call(who.vi, "files.remove", { fileId });
	});
});
