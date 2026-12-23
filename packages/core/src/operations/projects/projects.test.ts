import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	seedAutomation,
	seedBot,
	seedProject,
	seedProjectChat,
	seedRun,
	unique,
} from "../../authentication/seed.test-support.ts";
import { workspace } from "../../database/schema.ts";
import { closeDatabase, onDatabase } from "../../database/testing.ts";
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

	it("hides private project files and messages from a workspace Admin outside the project", async () => {
		const admin = await principals(await authenticators()).member(a.otherAdmin);
		const { fileId } = await call(who.ed, "files.create", {
			projectId: a.project,
			kind: "markdown",
		});
		expect(await operationOutcome(call, admin, "files.get", { fileId })).toBe("ResourceHidden");
		expect(
			await operationOutcome(call, admin, "chats.messages", { chatId: a.chat, limit: 10 }),
		).toBe("ResourceHidden");
		const chat = { projectId: a.project, chatId: a.chat };
		expect(
			await operationOutcome(call, admin, "chats.setResolved", { chatId: a.chat, resolved: true }),
		).toBe("ResourceHidden");
		expect(await operationOutcome(call, admin, "chats.remove", chat)).toBe("ResourceHidden");
		expect(await operationOutcome(call, admin, "projects.remove", { projectId: a.project })).toBe(
			"ResourceHidden",
		);
		expect(
			await operationOutcome(call, admin, "projects.listMembers", { projectId: a.project }),
		).toBe("ResourceHidden");
		expect(
			await operationOutcome(call, admin, "projects.addMember", {
				projectId: a.project,
				memberId: a.otherAdmin,
			}),
		).toBe("ResourceHidden");
	});

	it("lets members resolve and reopen a chat for one another, including by posting", async () => {
		const chatId = await seedProjectChat(a.workspace, a.project, a.ed);
		const read = (member: typeof who.ed) => call(member, "chats.get", { chatId, limit: 1 });
		await call(who.ed, "chats.setResolved", { chatId, resolved: true });
		expect(await read(who.vi)).toMatchObject({ chat: { resolvedAt: expect.any(String) } });
		await call(who.vi, "chats.setResolved", { chatId, resolved: false });
		expect(await read(who.ed)).toMatchObject({ chat: { resolvedAt: null } });
		await call(who.vi, "chats.setResolved", { chatId, resolved: true });
		await call(who.ed, "chats.send", {
			chatId,
			message: "@here One more thing",
			retryKey: crypto.randomUUID(),
		});
		expect(await read(who.vi)).toMatchObject({ chat: { resolvedAt: null } });
	});

	it("limits a Manager's chat deletion to shared chats in that project", async () => {
		const projectId = await seedProject(a.workspace, {
			leadBotId: a.pub.id,
			managers: [a.ed],
			members: [a.quinn],
			visibility: "public",
		});
		const shared = await seedProjectChat(a.workspace, projectId, a.quinn);
		const direct = await call(who.ed, "bots.open", { botId: a.pub.id });
		const privateChat = await seedProjectChat(a.workspace, direct.projectId, a.ed);
		const automationId = await seedAutomation(a.workspace, projectId);
		const feed = await call(who.ed, "chats.openAutomationFeed", {
			workspace: a.workspace,
			automationId,
		});
		const run = await seedRun(a.workspace, automationId, a.pub.id, "manual", {
			state: "completed",
		});

		for (const chatId of [a.chat, privateChat, run.chat, feed.id]) {
			expect(await operationOutcome(call, who.ed, "chats.remove", { projectId, chatId })).toBe(
				"ResourceHidden",
			);
		}
		expect(
			await operationOutcome(call, who.ed, "chats.remove", { ...direct, chatId: privateChat }),
		).toBe("ActionForbidden");
		expect(await operationOutcome(call, who.ed, "projects.remove", direct)).toBe("ActionForbidden");
		const target = { projectId, chatId: shared };
		expect(await operationOutcome(call, who.admin, "chats.remove", target)).toBe("ResourceHidden");
		expect(await operationOutcome(call, who.admin, "projects.remove", { projectId })).toBe(
			"ResourceHidden",
		);

		await call(who.ed, "chats.remove", target);
		const read = (chatId: string) =>
			operationOutcome(call, who.ed, "chats.get", { chatId, limit: 1 });
		expect(await read(shared)).toBe("ResourceHidden");
		const runs = await call(who.quinn, "automations.projectRuns", { projectId, limit: 1 });
		expect(runs.items).toMatchObject([{ chatId: run.chat }]);
		expect(await read(run.chat)).toBe("ok");
		await call(who.ed, "projects.remove", { projectId });
		expect(await read(run.chat)).toBe("ResourceHidden");
		expect(await read(privateChat)).toBe("ok");
		expect(await read(a.chat)).toBe("ok");
		expect(await call(who.ed, "bots.open", { botId: a.pub.id })).toEqual(direct);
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
	});

	it("checks that the member named by a roster change can be added or removed", async () => {
		const roster = { projectId: a.project };
		await expect(
			call(who.admin, "projects.addMember", { ...roster, memberId: who.outsider.userId }),
		).rejects.toMatchObject({ _tag: "NotInWorkspace" });
		await expect(
			call(who.ed, "projects.removeMember", { ...roster, memberId: a.admin }),
		).rejects.toMatchObject({ _tag: "ActionForbidden" });
		await expect(
			call(who.admin, "projects.removeMember", { ...roster, memberId: a.erin }),
		).rejects.toMatchObject({ _tag: "NotInProject" });
	});

	it("keeps Personal bots out of projects without revealing another member's bot", async () => {
		const erinsPersonal = await seedBot(a.workspace, {
			createdById: a.erin,
			visibility: "personal",
		});
		const projectId = await seedProject(a.workspace, {
			leadBotId: a.pub.id,
			managers: [a.ed, a.admin],
		});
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
			ownPersonalBot: ["PersonalBotInProject", "ResourceHidden", "PersonalBotInProject"],
		});
	});
});
