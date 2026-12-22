import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	seedBot,
	seedMember,
	seedProjectChat,
	seedWorkspace,
} from "../../authentication/seed.test-support.ts";
import { query } from "../../database/database.ts";
import { withBoundedReads } from "../../database/read-budget.test-support.ts";
import { chat } from "../../database/schema.ts";
import { closeDatabase, onDatabase } from "../../database/testing.ts";
import { recentParticipantsOf } from "./participants.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const BUSY_CHAT_MESSAGES = 6_000;
const DATABASE_HOOK_TIMEOUT_MS = 60_000;

/** The ids of who wrote in `chatId` lately, most recently active first, read as chat views read them. */
const participantIdsOf = (chatId: string) =>
	onDatabase((db) =>
		db
			.select({ participants: recentParticipantsOf(chat.id) })
			.from(chat)
			.where(eq(chat.id, chatId)),
	).then(([row]) => row?.participants.map((author) => author.memberId ?? author.botId));

/** Writes `count` messages by one author into `chatId`, `stepMs` apart, starting just after `fromMs`. */
const say = (
	chatId: string,
	author: { member: string } | { bot: string },
	count: number,
	fromMs: number,
	stepMs = 1,
) =>
	onDatabase((db) =>
		db.run(sql`
			with recursive ordinal(n) as (
				select 1 union all select n + 1 from ordinal where n < ${count}
			)
			insert into message (chat_id, author_member_id, author_bot_id, status, parts, content, created_at)
			select ${chatId}, ${"member" in author ? author.member : null}, ${"bot" in author ? author.bot : null},
				'complete', '[]', '', ${fromMs} + n * ${stepMs}
			from ordinal
		`),
	);

describe("recentParticipantsOf", () => {
	let workspaceId: string;
	let ada: string;
	let ben: string;
	let cleo: string;
	let botId: string;
	let projectId: string;
	const now = Date.now();

	beforeAll(async () => {
		workspaceId = await seedWorkspace();
		ada = await seedMember(workspaceId, "admin");
		ben = await seedMember(workspaceId, "editor");
		cleo = await seedMember(workspaceId, "editor");
		const bot = await seedBot(workspaceId);
		botId = bot.id;
		projectId = bot.defaultProject;
	}, DATABASE_HOOK_TIMEOUT_MS);

	afterAll(closeDatabase, DATABASE_HOOK_TIMEOUT_MS);

	it("counts a busy chat's last week, most recently active first", async () => {
		const chatId = await seedProjectChat(workspaceId, projectId, ada);
		await say(chatId, { member: cleo }, 1, now - 8 * DAY_MS);
		await say(chatId, { member: ada }, 1, now - 6 * DAY_MS);
		await say(chatId, { bot: botId }, BUSY_CHAT_MESSAGES, now - 5 * DAY_MS, 1000);
		await say(chatId, { member: ben }, 1, now - DAY_MS);

		expect(await participantIdsOf(chatId)).toEqual([ben, botId, ada]);
	});

	it("counts a quiet chat's last 100 messages when they reach past the week", async () => {
		const chatId = await seedProjectChat(workspaceId, projectId, ada);
		await say(chatId, { member: cleo }, 1, now - 30 * DAY_MS);
		await say(chatId, { member: ada }, 1, now - 29 * DAY_MS);
		await say(chatId, { bot: botId }, 98, now - 28 * DAY_MS);
		await say(chatId, { member: ben }, 1, now - 20 * DAY_MS);

		expect(await participantIdsOf(chatId)).toEqual([ben, botId, ada]);
	});

	it("counts every author of a chat with fewer than 100 messages", async () => {
		const chatId = await seedProjectChat(workspaceId, projectId, ada);
		await say(chatId, { member: cleo }, 1, now - 300 * DAY_MS);
		await say(chatId, { member: ben }, 1, now - 200 * DAY_MS);

		expect(await participantIdsOf(chatId)).toEqual([ben, cleo]);
	});

	it("finds where recent starts once per chat, not once per message", async () => {
		const chatId = await seedProjectChat(workspaceId, projectId, ada);
		await say(chatId, { bot: botId }, BUSY_CHAT_MESSAGES, now - 5 * DAY_MS, 1000);

		// About the instructions of reading each of the chat's messages once.
		const read = withBoundedReads(
			["message"],
			BUSY_CHAT_MESSAGES,
		)(
			query((db) =>
				db
					.select({ participants: recentParticipantsOf(chat.id) })
					.from(chat)
					.where(eq(chat.id, chatId)),
			),
		);

		await expect(read).resolves.toEqual([{ participants: [expect.objectContaining({ botId })] }]);
	});
});
