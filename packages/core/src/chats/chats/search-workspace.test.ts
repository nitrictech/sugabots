import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedProjectChat } from "../../authentication/seed.test-support.ts";
import { withBoundedReads } from "../../database/read-budget.test-support.ts";
import { closeDatabase, onDatabase, runOnDatabase } from "../../database/testing.ts";
import { asMember } from "../../operations/chats/testing.ts";
import {
	type CallOperation,
	operationsForTests,
	servedOperations,
} from "../../operations/testing.ts";
import type { BotPrincipal, MemberSession } from "../../principal.ts";
import { chatServicesForTests } from "../testing.ts";
import { aChatAwaitingReply, openTurn, runningTurns, runOver } from "../turns/testing.ts";

const UNRELATED_MATCHES = 10_000;
const DATABASE_HOOK_TIMEOUT_MS = 30_000;

/** What a search may read of messages and files: a tenth of the unrelated matches. */
const withBoundedSearchReads = withBoundedReads(["message", "file"], UNRELATED_MATCHES / 10);

describe("searching within the reached workspace", () => {
	let call: CallOperation;
	let member: MemberSession;
	let acting: BotPrincipal;
	let workspaceId: string;
	let targetChat: string;
	let after: string;

	beforeAll(async () => {
		const chats = await chatServicesForTests({ publishCommitted: () => Promise.resolve() });
		const fixtures = await servedOperations({ chats });
		const chatsAs = (memberId: string) => asMember(fixtures, memberId);
		const reached = await aChatAwaitingReply(chatsAs);
		const unrelated = await aChatAwaitingReply(chatsAs);
		workspaceId = reached.workspaceId;
		member = await chatsAs(reached.adminId).principal();
		targetChat = await seedProjectChat(workspaceId, reached.projectId, reached.adminId);

		const now = Date.now();
		after = new Date(now - 60_000).toISOString();
		await onDatabase((db) =>
			db.run(sql`
				insert into message (chat_id, author_bot_id, status, parts, content, created_at)
				values
					(${targetChat}, ${reached.botId}, 'complete', '[]', '@sam freight ready', ${now}),
					(${targetChat}, ${reached.botId}, 'complete', '[]', 'freight needs booking',
						${now - 60_000 - 1_000}),
					(${targetChat}, ${reached.botId}, 'complete', '[]', '', ${now})
			`),
		);
		await onDatabase((db) =>
			db.run(sql`
				with recursive ordinal(n) as (
					select 1 union all select n + 1 from ordinal where n < ${UNRELATED_MATCHES}
				)
				insert into message (chat_id, author_bot_id, status, parts, content, created_at)
				select ${unrelated.chatId}, ${unrelated.botId}, 'complete', '[]',
					'@sam freight scheduled ' || n, ${now}
				from ordinal
			`),
		);
		await onDatabase((db) =>
			db.run(sql`
				insert into chat_file (chat_id, message_id, kind, name, content_type, size, position)
				select chat_id, id, 'bot_attachment', 'freight-manifest.pdf', 'application/pdf', 2048, 0
				from message
				where (chat_id = ${targetChat} and content = '') or chat_id = ${unrelated.chatId}
			`),
		);

		const [run] = await runOnDatabase(runningTurns(reached.chatId));
		if (!run) throw new Error("The chat has no turn");
		({ principal: acting } = await runOver(chats)(openTurn(run)));
		const operations = await operationsForTests({ chats });
		call = (principal, name, input) =>
			withBoundedSearchReads(operations[name](principal, input, { kind: "request" }));
	}, DATABASE_HOOK_TIMEOUT_MS);

	afterAll(closeDatabase, DATABASE_HOOK_TIMEOUT_MS);

	it("counts unread mentions without reading matches from unrelated chats", async () => {
		expect(await call(member, "chats.attention", { workspace: workspaceId })).toMatchObject({
			unreadForYou: 1,
		});
	});

	it("searches reached chats within its time range without reading unrelated matches", async () => {
		expect(
			await call(acting, "chats.searchHistory", { chat: "all", query: "freight", after }),
		).toEqual({
			messages: [
				expect.objectContaining({ chatId: targetChat, text: "@sam freight ready" }),
				expect.objectContaining({
					chatId: targetChat,
					text: expect.stringContaining("[Attached freight-manifest.pdf"),
				}),
			],
			more: false,
		});
	});
});
