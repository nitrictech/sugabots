import { sql } from "drizzle-orm";
import { Effect } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { seedProjectChat } from "../../authentication/seed.test-support.ts";
import { withBoundedReads } from "../../database/read-budget.test-support.ts";
import { closeDatabase, onDatabase } from "../../database/testing.ts";
import { asMember } from "../../operations/chats/testing.ts";
import { servedOperations } from "../../operations/testing.ts";
import { readingWorkspace } from "../../operations/workspace-openings.ts";
import type { UserSession } from "../../principal.ts";
import { proveReachSet, type ReachSet } from "../../proofs/reach-set.ts";
import type { CanReadWorkspace } from "../../proofs/workspace-permissions.ts";
import { chatServicesForTests } from "../testing.ts";
import { aChatAwaitingReply } from "../turns/testing.ts";
import { ChatView } from "./chat-view.ts";

/** How many mentions of Sam each chat holds: read, too old, or unread. */
const MENTIONS = 2_000;
/** Newer messages that look like mentions of Sam but name someone else, more than one read of candidates. */
const NEAR_MISSES = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const DATABASE_HOOK_TIMEOUT_MS = 60_000;
/** What makes each message's parts large, as a long reply's are. */
const BULK = "x".repeat(4_000);

/**
 * What a read may read of messages: about one row per unread mention, as it
 * reads past those Sam has read or that are older than the window.
 */
const withBoundedMessageReads = withBoundedReads(["message"], 2 * MENTIONS);

describe("what waits for a member among many mentions", () => {
	let services: Awaited<ReturnType<typeof chatServicesForTests>>;
	let sam: UserSession;
	let workspaceId: string;
	let unreadChat: string;

	beforeAll(async () => {
		services = await chatServicesForTests({ publishCommitted: () => Promise.resolve() });
		const fixtures = await servedOperations({ chats: services });
		const chatsAs = (memberId: string) => asMember(fixtures, memberId);
		const reached = await aChatAwaitingReply(chatsAs);
		workspaceId = reached.workspaceId;
		sam = await chatsAs(reached.adminId).principal();
		const { projectId, adminId, botId } = reached;
		const readChat = await seedProjectChat(workspaceId, projectId, adminId);
		const oldChat = await seedProjectChat(workspaceId, projectId, adminId);
		unreadChat = await seedProjectChat(workspaceId, projectId, adminId);
		const now = Date.now();
		const say = (chatId: string, count: number, content: string, createdAt: string) =>
			onDatabase((db) =>
				db.run(sql`
					with recursive ordinal(n) as (
						select 1 union all select n + 1 from ordinal where n < ${count}
					)
					insert into message (chat_id, author_bot_id, status, parts, content, created_at)
					select ${chatId}, ${botId}, 'complete',
						json_array(json_object('type', 'text', 'text', ${sql.raw(content)} || ' ' || ${BULK})),
						${sql.raw(content)}, ${sql.raw(createdAt)}
					from ordinal
				`),
			);
		const dayAgo = now - DAY_MS;
		// Sam joined before even the messages outside the attention window.
		const joinedAt = now - 60 * DAY_MS;
		await onDatabase((db) =>
			db.run(sql`update membership set created_at=${joinedAt} where user_id=${adminId}`),
		);
		await onDatabase((db) =>
			db.run(sql`update member_handle set assigned_at=${joinedAt} where user_id=${adminId}`),
		);
		await onDatabase((db) =>
			db.run(sql`update project_member set created_at=${joinedAt} where member_id=${adminId}`),
		);
		await say(readChat, MENTIONS, `'@sam look at ' || n`, `${dayAgo} + n`);
		await say(oldChat, MENTIONS, `'@sam look at ' || n`, `${now - 40 * DAY_MS} + n`);
		await say(unreadChat, MENTIONS, `'@sam look at ' || n`, `${dayAgo} + n`);
		// All written at once, so the candidates are read on past a tie.
		await say(unreadChat, NEAR_MISSES, `'@sam-slater look at ' || n`, `${dayAgo + MENTIONS + 1}`);
		await onDatabase((db) =>
			db.run(sql`
				insert into read_cursor (chat_id, member_id, read_through)
				values (${readChat}, ${adminId}, ${now - DAY_MS / 2})
			`),
		);
	}, DATABASE_HOOK_TIMEOUT_MS);

	afterAll(closeDatabase, DATABASE_HOOK_TIMEOUT_MS);

	/** `read` of the chat view, as Sam reads the workspace. */
	const asSam = <A>(
		read: <P, W>(
			view: ChatView.Interface,
			canRead: CanReadWorkspace<P, W>,
			reach: ReachSet<P, W>,
		) => Effect.Effect<A>,
	) =>
		withBoundedMessageReads(
			Effect.gen(function* () {
				const view = yield* ChatView.Service;
				return yield* readingWorkspace(sam, workspaceId, (canRead) =>
					read(view, canRead, proveReachSet(canRead.inWorkspace)),
				);
			}).pipe(Effect.provide(ChatView.layer), Effect.provideContext(services)),
		);

	it("counts the unread mentions without reading those read or too old", async () => {
		const counted = await asSam((view, canRead, reach) => view.attention(canRead, reach));

		expect(counted.unreadForYou).toBe(MENTIONS);
	});

	it("lists the newest unread mentions, past the messages naming someone else", async () => {
		const listed = await asSam((view, canRead, reach) => view.unreadMentions(canRead, reach, 3));

		expect(listed).toEqual([
			expect.objectContaining({
				chatId: unreadChat,
				preview: expect.stringMatching(new RegExp(`^@sam look at ${MENTIONS}\\b`)),
			}),
			expect.objectContaining({
				preview: expect.stringMatching(new RegExp(`^@sam look at ${MENTIONS - 1}\\b`)),
			}),
			expect.objectContaining({
				preview: expect.stringMatching(new RegExp(`^@sam look at ${MENTIONS - 2}\\b`)),
			}),
		]);
	});
});
