import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedMessage, seedProjectChat } from "../../authentication/seed.test-support.ts";
import { closeDatabase } from "../../database/testing.ts";
import { authenticators, buildWorld, principals } from "../../proofs/world.test-support.ts";
import { type CallOperation, servedOperations } from "../testing.ts";

describe.skipIf(!process.env.DATABASE_URL)("project access in direct chats", () => {
	let as: ReturnType<typeof principals>;
	let call: CallOperation;
	beforeAll(async () => {
		as = principals(await authenticators());
		call = await servedOperations();
	});
	afterAll(closeDatabase);

	it.each(["pub", "personal"] as const)(
		"uses the member's choices even when %s isn't in the project",
		async (bot) => {
			const { a, b } = await buildWorld();
			const ed = await as.member(a.ed);
			const botId = a[bot].id;
			const home = await call(ed, "bots.open", { botId });
			const direct = async () =>
				as.botFor(a.ed, botId, await seedProjectChat(a.workspace, home.projectId, a.ed));
			await seedMessage(a.chat, { member: a.ed });
			const decision = await seedMessage(a.otherChat, { member: a.ed });
			await seedMessage(b.chat, { member: a.ed });
			const first = await direct();
			const { settings } = await call(ed, "projects.directChatAccess", home);
			expect(settings.default).toBe("ask");
			const earlier = await seedProjectChat(a.workspace, home.projectId, a.ed);
			await seedMessage(earlier, { member: a.ed });
			const own = await call(first, "workspaces.searchInChat", {
				query: "hello",
				projectId: home.projectId,
			});
			expect(own.messages.map((hit) => hit.chatId)).toEqual([earlier]);
			await expect(
				call(first, "workspaces.searchInChat", { query: "hello", projectId: a.otherProject }),
			).rejects.toMatchObject({ _tag: "ApprovalNeeded" });
			await call(ed, "projects.setDirectChatAccess", {
				...home,
				settings: {
					...settings,
					default: "deny",
					projects: { [a.otherProject]: { read: "allow", change: "ask" } },
				},
			});

			const next = await direct();
			const found = await call(next, "workspaces.searchInChat", { query: "hello" });
			expect(found.sources?.[decision]).toContain(`/chats/${a.otherChat}?message=${decision}`);
			expect(
				found.messages.filter((hit) => hit.projectId !== home.projectId).map((hit) => hit.chatId),
			).toEqual([a.otherChat]);
			await expect(
				call(next, "chats.searchHistory", { chat: a.chat, query: "hello" }),
			).rejects.toMatchObject({ _tag: "ApprovalRefused" });
			const resolve = { chatId: a.otherChat, resolved: true };
			await expect(call(next, "chats.setResolved", resolve)).rejects.toMatchObject({
				_tag: "ApprovalNeeded",
			});
			await call(ed, "projects.setDirectChatAccess", {
				...home,
				settings: {
					...(await call(ed, "projects.directChatAccess", home)).settings,
					default: "allow",
					projects: { [a.otherProject]: { read: "deny" } },
				},
			});
			const changed = await direct();
			await call(changed, "chats.setResolved", resolve);
			await expect(
				call(changed, "chats.searchHistory", { chat: a.otherChat, query: "hello" }),
			).rejects.toMatchObject({ _tag: "ApprovalRefused" });
			await expect(
				call(changed, "chats.searchHistory", { chat: b.chat, query: "hello" }),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
			const run = await as.run(a.workspace, home.projectId, botId);
			await expect(
				call(run.principal, "chats.searchHistory", { chat: a.otherChat, query: "hello" }),
			).rejects.toMatchObject({ _tag: "ResourceHidden" });
		},
	);

	it("keeps grants private and requires fresh consent after a Shared bot changes", async () => {
		const { a } = await buildWorld();
		const ed = await as.member(a.ed);
		const admin = await as.member(a.admin);
		const botId = a.pub.id;
		const home = await call(ed, "bots.open", { botId });
		const ask = await as.botFor(
			a.ed,
			botId,
			await seedProjectChat(a.workspace, home.projectId, a.ed),
		);
		const { settings } = await call(ed, "projects.directChatAccess", home);
		const save = {
			...home,
			settings: {
				...settings,
				default: "allow" as const,
				projects: { [a.project]: { change: "deny" as const } },
			},
		};
		await call(ed, "projects.setDirectChatAccess", save);
		for (const other of [admin, ask]) {
			await expect(call(other, "projects.directChatAccess", home)).rejects.toMatchObject({
				_tag: other === admin ? "ResourceHidden" : "ActionForbidden",
			});
			await expect(call(other, "projects.setDirectChatAccess", save)).rejects.toMatchObject({
				_tag: other === admin ? "ResourceHidden" : "ActionForbidden",
			});
		}
		for (const [who, id] of [
			[admin, botId],
			[ed, a.helper.id],
		] as const) {
			const own = await call(who, "bots.open", { botId: id });
			expect((await call(who, "projects.directChatAccess", own)).settings.default).toBe("ask");
		}

		await expect(call(ed, "projects.setDirectChatAccess", save)).rejects.toMatchObject({
			_tag: "DirectChatAccessChanged",
		});
		const beforeUpdate = await call(ed, "projects.directChatAccess", home);
		await call(ed, "bots.update", { botId, changes: { name: "Fig" } });
		const input = { query: "hello", projectId: a.otherProject };
		await call(ask, "workspaces.searchInChat", input);
		await call(ed, "bots.update", { botId, changes: { instructions: "Help with planning" } });
		await expect(call(ask, "workspaces.searchInChat", input)).rejects.toMatchObject({
			_tag: "ApprovalRefused",
		});
		const updated = await as.botFor(
			a.ed,
			botId,
			await seedProjectChat(a.workspace, home.projectId, a.ed),
		);
		await expect(call(updated, "workspaces.searchInChat", input)).rejects.toMatchObject({
			_tag: "ApprovalNeeded",
		});
		await expect(
			call(ed, "projects.setDirectChatAccess", { ...home, settings: beforeUpdate.settings }),
		).rejects.toMatchObject({
			_tag: "DirectChatAccessChanged",
		});
		expect(await call(ed, "projects.directChatAccess", home)).toMatchObject({
			botChanged: true,
			settings: { default: "ask", projects: { [a.project]: { change: "deny" } } },
		});
	});
});
