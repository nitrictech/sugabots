import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	seedAutomation,
	seedMessage,
	seedProjectChat,
	seedRun,
	seedTurn,
} from "../../authentication/seed.test-support.ts";
import { closeDatabase } from "../../database/testing.ts";
import { authenticators, buildWorld, principals } from "../../proofs/world.test-support.ts";
import { type CallOperation, servedOperations } from "../testing.ts";

describe.skipIf(!process.env.DATABASE_URL)("private automation project access", () => {
	let as: ReturnType<typeof principals>;
	let call: CallOperation;
	beforeAll(async () => {
		as = principals(await authenticators());
		call = await servedOperations();
	});
	afterAll(closeDatabase);

	const run = async (
		workspace: string,
		botId: string,
		automationId: string,
		trigger: "routine" | "webhook" = "routine",
	) => {
		const { chat, triggerMessage } = await seedRun(workspace, automationId, botId, trigger);
		return as.turn(await seedTurn(chat, botId, triggerMessage, { reason: "automation" }));
	};

	it("keeps each automation's choices separate from direct chats with a Shared bot", async () => {
		const { a } = await buildWorld();
		const ed = await as.member(a.ed);
		const botId = a.helper.id;
		const home = await call(ed, "bots.open", { botId });
		await call(ed, "projects.setDirectChatAccess", {
			...home,
			settings: {
				...(await call(ed, "projects.directChatAccess", home)).settings,
				default: "allow",
			},
		});
		const first = { ...home, automationId: await seedAutomation(a.workspace, home.projectId) };
		const second = { ...home, automationId: await seedAutomation(a.workspace, home.projectId) };
		const turn = (automationId: string) => run(a.workspace, botId, automationId);
		await seedMessage(a.chat, { member: a.ed });
		await seedMessage(a.otherChat, { member: a.ed });
		const search = async (automationId: string) => {
			const found = await call(await turn(automationId), "workspaces.searchInChat", {
				query: "hello",
			});
			return found.messages.map((hit) => hit.chatId);
		};
		expect(await search(first.automationId)).toEqual([]);
		const { settings } = await call(ed, "automations.projectAccess", first);
		const grant = {
			...first,
			settings: {
				...settings,
				projects: { [a.project]: { read: "allow" as const } },
			},
		};
		await call(ed, "automations.setProjectAccess", grant);
		expect(await search(second.automationId)).toEqual([]);
		await call(ed, "automations.setProjectAccess", {
			...second,
			settings: {
				...settings,
				projects: { [a.otherProject]: { read: "allow", change: "allow" } },
			},
		});
		expect(await search(first.automationId)).toEqual([a.chat]);
		const privateRun = await turn(first.automationId);
		await expect(
			call(privateRun, "chats.get", { chatId: a.chat, limit: 10 }),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(call(privateRun, "automations.remove", second)).rejects.toMatchObject({
			_tag: "ActionForbidden",
		});
		expect(await search(second.automationId)).toEqual([a.otherChat]);
		await expect(
			call(await turn(first.automationId), "chats.setResolved", {
				chatId: a.chat,
				resolved: true,
			}),
		).rejects.toMatchObject({ _tag: "ApprovalRefused" });
		await call(await turn(second.automationId), "chats.setResolved", {
			chatId: a.otherChat,
			resolved: true,
		});
	});

	it("doesn't open a Personal bot's private chats to a webhook given project access", async () => {
		const { a } = await buildWorld();
		const ed = await as.member(a.ed);
		const botId = a.personal.id;
		const { projectId } = await call(ed, "bots.open", { botId });
		const automationId = await seedAutomation(a.workspace, projectId);
		const privateChat = await seedProjectChat(a.workspace, projectId, a.ed);
		await seedMessage(privateChat, { member: a.ed });
		await seedMessage(a.chat, { member: a.ed });
		await call(ed, "automations.setProjectAccess", {
			projectId,
			automationId,
			settings: {
				botRevision: 0,
				version: 0,
				default: "deny",
				projects: { [a.project]: { read: "allow" } },
			},
		});
		const triggered = await run(a.workspace, botId, automationId, "webhook");
		const result = await call(triggered, "workspaces.searchInChat", { query: "hello" });
		expect(result.messages.map((hit) => hit.chatId)).toEqual([a.chat]);
	});

	it("only accepts the owner's current choices for projects they belong to in this workspace", async () => {
		const { a, b } = await buildWorld();
		const ed = await as.member(a.ed);
		const { projectId } = await call(ed, "bots.open", { botId: a.pub.id });
		const target = { projectId, automationId: await seedAutomation(a.workspace, projectId) };
		const { settings } = await call(ed, "automations.projectAccess", target);
		const save = {
			...target,
			settings: {
				...settings,
				projects: { [a.project]: { read: "allow" as const } },
			},
		};
		const admin = await as.member(a.admin);
		await expect(call(admin, "automations.projectAccess", target)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		await expect(call(admin, "automations.setProjectAccess", save)).rejects.toMatchObject({
			_tag: "ResourceHidden",
		});
		await expect(
			call(ed, "automations.setProjectAccess", {
				...save,
				settings: { ...save.settings, projects: { [b.project]: { read: "allow" } } },
			}),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await expect(
			call(admin, "automations.setProjectAccess", {
				...save,
				projectId: a.project,
				automationId: await seedAutomation(a.workspace, a.project),
			}),
		).rejects.toMatchObject({ _tag: "ResourceHidden" });
		await call(ed, "automations.setProjectAccess", save);
		await expect(call(ed, "automations.setProjectAccess", save)).rejects.toMatchObject({
			_tag: "DirectChatAccessChanged",
		});
	});
});
