import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	seedAutomation,
	seedBot,
	seedMessage,
	seedPage,
	seedProject,
	seedProjectChat,
	seedRoutine,
	seedWebhookTrigger,
	unique,
} from "../../authentication/seed.test-support.ts";
import { workspace } from "../../database/schema.ts";
import { closeDatabase, onDatabase, runOnPostgres } from "../../database/testing.ts";
import {
	authenticators,
	buildWorld,
	everyKindOfPrincipal,
	principals,
	type World,
} from "../../proofs/world.test-support.ts";
import { type CallOperation, operationOutcome, servedOperations } from "../testing.ts";

/**
 * What the projects operations prove beyond the rule `permissions.test.ts`
 * states for each: the workspace a slug names, what a run is shown it may do,
 * that a bot's default project has no settings of its own, and that a bot an
 * operation names besides the project must be one the member reaches.
 *
 * The world is `buildWorld`'s: in workspace A, Ed (an editor) made the public
 * bot Pub, which leads the private project J with Helper in it, and his
 * personal bot Personal; Erin (an editor) made her own.
 */
describe("the projects operations, beyond who may call them", () => {
	let call: CallOperation;
	let a: World["a"];
	let who: Awaited<ReturnType<typeof everyKindOfPrincipal>>;

	beforeAll(async () => {
		const world = await buildWorld();
		a = world.a;
		call = await servedOperations();
		who = await everyKindOfPrincipal(world, principals(await authenticators()));
	});

	afterAll(async () => {
		await closeDatabase();
	});

	it("takes the workspace by its slug, and hides a slug no workspace has", async () => {
		const [found] = await onDatabase((db) =>
			db.select({ slug: workspace.slug }).from(workspace).where(eq(workspace.id, a.workspace)),
		);
		const listed = await call(who.ed, "projects.list", { workspace: found?.slug ?? "" });

		expect(listed.map(({ id }) => id)).toContain(a.project);
		expect(
			await operationOutcome(call, who.ed, "projects.list", { workspace: `nobody-${unique()}` }),
		).toBe("ResourceHidden");
	});

	it("keeps a resolved chat and its files readable until an archived project is deleted", async () => {
		const projectId = await seedProject(a.workspace, {
			leadBotId: a.pub.id,
			members: [a.ed, a.vi],
		});
		const input = { projectId };
		const chatId = await seedProjectChat(a.workspace, projectId, a.ed);
		const messageId = await seedMessage(chatId, { member: a.ed });
		const fileId = await seedPage(chatId);
		await call(who.admin, "chats.setResolved", { chatId, resolved: true });

		await expect(call(who.admin, "projects.remove", input)).rejects.toMatchObject({
			_tag: "ProjectMustBeArchived",
		});
		const archived = await call(who.ed, "projects.archive", input);
		expect(archived).toMatchObject({
			archivedAt: expect.any(String),
			isMember: true,
			permissions: { archive: true, delete: false },
		});
		const listed = await call(who.vi, "projects.list", { workspace: a.workspace });
		expect(listed.find(({ id }) => id === projectId)).toMatchObject({
			archivedAt: archived.archivedAt,
			permissions: {
				archive: false,
				delete: false,
				resources: { readHistory: true, resolveChats: false },
			},
		});
		expect(await call(who.admin, "projects.archive", input)).toMatchObject({
			archivedAt: archived.archivedAt,
			permissions: { delete: true },
		});
		expect(await call(who.vi, "chats.projectChats", input)).toMatchObject({
			chats: [
				expect.objectContaining({
					chat: expect.objectContaining({ id: chatId, resolvedAt: expect.any(String) }),
				}),
			],
		});
		expect(await call(who.vi, "chats.get", { chatId, limit: 20 })).toMatchObject({
			messages: [expect.objectContaining({ id: messageId, content: "Hello" })],
		});
		expect(await call(who.vi, "files.listInProject", input)).toContainEqual(
			expect.objectContaining({ id: fileId }),
		);
		expect(
			await call(who.edsAssistant, "chats.searchHistory", { chat: "all", query: "Hello" }),
		).toMatchObject({
			messages: expect.arrayContaining([expect.objectContaining({ chatId, text: "Hello" })]),
		});
		expect(await call(who.edsAssistant, "workspaces.guide", {})).toMatchObject({
			projects: expect.arrayContaining([
				expect.objectContaining({ id: projectId, archived: true }),
			]),
		});

		await expect(
			call(who.vi, "chats.send", { chatId, message: "More", retryKey: crypto.randomUUID() }),
		).rejects.toMatchObject({ _tag: "ProjectArchived" });
		await expect(
			call(who.admin, "chats.startProjectChat", {
				...input,
				message: "More",
				retryKey: crypto.randomUUID(),
			}),
		).rejects.toMatchObject({ _tag: "ProjectArchived" });
		await expect(call(who.vi, "projects.unarchive", input)).rejects.toMatchObject({
			_tag: "ActionForbidden",
		});
		await expect(call(who.ed, "projects.unarchive", input)).resolves.toMatchObject({
			archivedAt: null,
		});
		await call(who.admin, "projects.archive", input);
		await call(who.admin, "projects.remove", input);
		await expect(call(who.vi, "chats.get", { chatId, limit: 20 })).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
	});

	it("cancels queued runs and leaves automations paused after unarchiving", async () => {
		const projectId = await seedProject(a.workspace, { leadBotId: a.pub.id, members: [a.ed] });
		const automationId = await seedAutomation(a.workspace, projectId);
		const untouchedAutomation = await seedAutomation(a.workspace, projectId);
		const input = { projectId, automationId };
		const routineId = await seedRoutine(automationId, a.workspace, -60);
		const triggerId = await seedWebhookTrigger(automationId, a.workspace, { kind: "bearer" }, null);
		const auth = await authenticators();
		const routine = await runOnPostgres(auth.systemWork.dueRoutine(routineId));
		const webhook = await runOnPostgres(
			auth.webhook.trigger(triggerId, { headers: {}, body: new Uint8Array(), payload: {} }),
		);
		const run = await call(who.admin, "automations.run", {
			...input,
			requestId: crypto.randomUUID(),
		});

		await call(who.ed, "projects.archive", { projectId });
		await expect(
			call(routine, "automations.runDueRoutine", { triggerId: routineId }),
		).resolves.toBeUndefined();
		await expect(
			call(webhook, "automations.webhook", { triggerId, headers: {}, payload: {} }),
		).rejects.toMatchObject({ _tag: "WebhookRefused" });
		await expect(
			call(who.admin, "chats.openAutomationFeed", {
				workspace: a.workspace,
				automationId: untouchedAutomation,
			}),
		).rejects.toMatchObject({ _tag: "ProjectArchived" });
		await expect(
			call(who.admin, "chats.openAutomationFeed", { workspace: a.workspace, automationId }),
		).resolves.toMatchObject({ automationId });
		await expect(
			call(who.admin, "automations.run", { ...input, requestId: crypto.randomUUID() }),
		).rejects.toMatchObject({ _tag: "AutomationTriggerRejected" });
		await expect(
			call(who.admin, "automations.update", { ...input, changes: { state: "enabled" } }),
		).rejects.toMatchObject({ _tag: "ProjectArchived" });
		const changes = [
			["automations.update", { ...input, changes: { name: "Renamed" } }],
			["automations.addTrigger", { ...input, trigger: { kind: "webhook" } }],
			[
				"automations.updateTrigger",
				{
					...input,
					triggerId: routineId,
					trigger: {
						kind: "routine",
						schedule: { repeat: "cron", expression: "0 10 * * *" },
						timezone: "UTC",
					},
				},
			],
			["automations.removeTrigger", { ...input, triggerId: routineId }],
			["automations.rotateSecret", { ...input, triggerId }],
			["automations.remove", input],
		] as const;
		for (const [operation, changesTo] of changes) {
			await expect(call(who.admin, operation, changesTo)).rejects.toMatchObject({
				_tag: "ProjectArchived",
			});
		}
		await call(who.ed, "projects.unarchive", { projectId });

		expect(await call(who.admin, "automations.list", { projectId })).toContainEqual(
			expect.objectContaining({
				id: automationId,
				state: "paused",
				status: {
					latestRun: expect.objectContaining({ id: run.runId, state: "cancelled" }),
					failing: false,
				},
			}),
		);
		await expect(
			call(who.admin, "automations.update", { ...input, changes: { state: "enabled" } }),
		).resolves.toMatchObject({
			automation: { state: "enabled" },
		});
	});

	it("shows a principal acting for no member each bot with nothing it may do", async () => {
		const bots = await call(who.run, "projects.listBots", { projectId: a.project });

		expect(bots.map(({ id }) => id).toSorted()).toEqual([a.pub.id, a.helper.id].toSorted());
		for (const shown of bots) {
			expect(shown.pinned).toBe(false);
			expect(shown.permissions.update).toBe(false);
		}
	});

	it("refuses a bot's default project, which takes its settings from its bot, even to the bot's managers", async () => {
		expect(
			await operationOutcome(call, who.admin, "projects.update", {
				projectId: a.pub.defaultProject,
				changes: { name: "Ours" },
			}),
		).toBe("ActionForbidden");
		await expect(
			call(who.admin, "projects.archive", { projectId: a.pub.defaultProject }),
		).rejects.toMatchObject({ _tag: "ActionForbidden" });
	});

	it("checks that the member named by a roster change can be added or removed", async () => {
		const roster = { projectId: a.project };
		await expect(
			call(who.ed, "projects.addMember", { ...roster, memberId: who.outsider.member }),
		).rejects.toMatchObject({ _tag: "NotInWorkspace" });
		await expect(
			call(who.ed, "projects.removeMember", { ...roster, memberId: a.admin }),
		).rejects.toMatchObject({ _tag: "AdministratorInEveryProject" });
		await expect(
			call(who.ed, "projects.removeMember", { ...roster, memberId: a.erin }),
		).rejects.toMatchObject({ _tag: "NotInProject" });
	});

	it("hides a bot the member can't reach, as a project's lead or a bot added to it, and refuses their own personal bot", async () => {
		const erinsPersonal = await seedBot(a.workspace, {
			createdById: a.erin,
			visibility: "personal",
		});
		const projectId = await seedProject(a.workspace, { leadBotId: a.pub.id, members: [a.ed] });
		const naming = (botId: string) =>
			Promise.all([
				operationOutcome(call, who.ed, "projects.create", {
					workspace: a.workspace,
					name: `Project ${unique()}`,
					leadBotId: botId,
				}),
				operationOutcome(call, who.admin, "projects.update", {
					projectId,
					changes: { leadBotId: botId },
				}),
				operationOutcome(call, who.ed, "projects.addBot", { projectId, botId }),
			]);

		expect({
			someoneElsesPersonalBot: await naming(erinsPersonal.id),
			ownPersonalBot: await naming(a.personal.id),
		}).toEqual({
			someoneElsesPersonalBot: ["ResourceHidden", "ResourceHidden", "ResourceHidden"],
			ownPersonalBot: ["BotNotPublic", "ResourceHidden", "BotNotPublic"],
		});
	});
});
