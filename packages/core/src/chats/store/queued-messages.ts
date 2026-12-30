export * as QueuedMessages from "./queued-messages.ts";

import type { Message } from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, arrayOverlaps, asc, eq, not } from "drizzle-orm";
import { Effect } from "effect";
import { query, writtenRow } from "../../database/database.ts";
import {
	chatFile,
	message,
	type QueuedMessageRow,
	queuedMessage,
	turn,
} from "../../database/schema.ts";
import { among } from "../../database/sql.ts";
import type { ChatFileStore } from "../../files/chat-file-store.ts";
import type { ChatEvent } from "../events.ts";
import { Turns } from "../turns/turns.ts";
import { type AttachedFileRow, orderedFiles, toFilePart } from "./file-parts.ts";
import { toMember } from "./participants.ts";
import type { PreparedPost } from "./store.ts";

export interface Entry extends QueuedMessageRow {
	readonly files: readonly AttachedFileRow[];
}

export type ReplyEnd = Extract<ChatEvent, { _tag: "LaneReleased" | "TurnAbandoned" }>;

interface Owner {
	readonly chatId: string;
	readonly authorMemberId: string;
}

const ownedBy = ({ chatId, authorMemberId }: Owner) =>
	and(eq(queuedMessage.chatId, chatId), eq(queuedMessage.authorMemberId, authorMemberId));

/** The same work that gates a send drives the composer, even when the
 * corresponding reply has scrolled out of the requested page. */
export const forMember = (owner: Owner) =>
	Effect.gen(function* () {
		const replies = yield* Turns.TurnRequests.repliesFor(owner.chatId, owner.authorMemberId);
		const pending = new Map<string, string | undefined>();
		for (const { botId, askingBotId, turnId } of replies) {
			if (askingBotId && !pending.has(askingBotId)) pending.set(askingBotId, undefined);
			if (!pending.has(botId) || turnId) pending.set(botId, turnId ?? undefined);
		}
		const rows = yield* query((db) =>
			db.query.queuedMessage.findMany({
				columns: { id: true, content: true, revision: true, botIds: true, waitingFor: true },
				where: { ...owner },
				orderBy: { id: "asc" },
				with: { files: orderedFiles },
			}),
		);
		const paused = !rows[0]?.waitingFor.length;
		const queuedMessages = rows.map(({ id, content, revision, botIds, files }) => ({
			id,
			content,
			revision,
			botIds,
			paused,
			files: files.map(toFilePart),
		}));
		return {
			...(pending.size && {
				pendingReplies: Array.from(pending, ([botId, steerTurnId]) => ({ botId, steerTurnId })),
			}),
			...(queuedMessages.length && { queuedMessages }),
		};
	});

export const find = (owner: Owner, id: string) =>
	query((db) =>
		db.query.queuedMessage.findFirst({ where: { ...owner, id }, with: { files: orderedFiles } }),
	);

export const first = (owner: Owner) =>
	query((db) =>
		db.query.queuedMessage.findFirst({
			columns: { id: true, waitingFor: true },
			where: { ...owner },
			orderBy: { id: "asc" },
		}),
	);

export function receipt(draft: PreparedPost, entry: Entry): Message {
	return {
		id: entry.id,
		chatId: entry.chatId,
		retryKey: entry.retryKey,
		author: toMember(draft.author),
		status: "complete",
		queued: true,
		content: entry.content,
		parts: [
			...(entry.content ? [{ type: "text" as const, text: entry.content }] : []),
			...entry.files.map(toFilePart),
		],
		...(draft.replyTo && { replyTo: draft.replyTo }),
		createdAt: entry.createdAt.toISOString(),
	};
}

/** A bot is still answering the member while its helpers work. */
const blocking = (
	chatId: string,
	replies: readonly Turns.TurnRequests.PendingReply[],
	botIds: string[],
	asked: Set<string> = new Set(),
) =>
	replies
		.filter(
			({ botId, askingBotId, triggerMessageId }) =>
				botIds.includes(botId) ||
				(askingBotId && botIds.includes(askingBotId)) ||
				asked.has(triggerMessageId),
		)
		.map((reply) => Turns.TurnRequests.executionKey({ chatId, ...reply }));

/** On resume check the other recipients too. Some may still be waiting for approval. */
export const pendingFor = (entry: QueuedMessageRow) =>
	Effect.map(Turns.TurnRequests.repliesFor(entry.chatId, entry.authorMemberId), (replies) =>
		blocking(entry.chatId, replies, entry.botIds),
	);

/** A helper or hand-back may have ended before the asking turn's lane
 * released. Follow the reply, even when an edit changed the next recipient.
 * Read pending work first: any later release waits for this chat lock. */
export const afterRelease = (entry: QueuedMessageRow, released: ReplyEnd) =>
	Effect.gen(function* () {
		const replies = yield* Turns.TurnRequests.repliesFor(entry.chatId, entry.authorMemberId);
		const asked = yield* query((db) => Turns.followUpQuestions(db, released));
		if (!asked) return null;
		const remaining = new Set(entry.waitingFor);
		remaining.delete(Turns.TurnRequests.executionKey(released));
		for (const key of blocking(entry.chatId, replies, entry.botIds, asked)) remaining.add(key);
		return [...remaining];
	});

/**
 * Decide a member's send under the chat lock. A steer names one of the
 * member's current replies. A stale shortcut is an ordinary send, but a
 * stale attempt to promote a saved message leaves it in place.
 */
export const admit = (
	files: ChatFileStore.Interface,
	draft: PreparedPost,
	botIds: string[],
	steerTurnId: string | undefined,
) =>
	Effect.gen(function* () {
		const owner = { chatId: draft.chatId, authorMemberId: draft.author.id };
		const head = yield* first(owner);
		const queue = (waitingFor: string[]) =>
			Effect.map(
				enqueue(files, draft, botIds, waitingFor),
				(message) => ({ kind: "queued", message }) as const,
			);
		if (!steerTurnId && head?.waitingFor.length) return yield* queue([]);

		// Hold the same locks as opening a turn and giving the floor. The
		// reply cannot start between checking for it and joining its request.
		for (const botId of botIds.toSorted()) {
			yield* Turns.TurnRequests.lockOpening({ chatId: draft.chatId, botId });
		}
		const [botId] = botIds;
		if (
			steerTurnId &&
			botId &&
			botIds.length === 1 &&
			(yield* Turns.TurnRequests.lockSteerTarget(draft.chatId, botId, draft.author.id, steerTurnId))
		)
			return { kind: "steer", turnId: steerTurnId } as const;
		if (draft.id) return yield* new ResourceHidden({ resource: "turn" });
		if (head?.waitingFor.length) return yield* queue([]);
		const replies = yield* Turns.TurnRequests.repliesFor(owner.chatId, owner.authorMemberId);
		const waiting = blocking(draft.chatId, replies, botIds);
		if (!waiting.length) return { kind: head ? "separate" : "post" } as const;
		if (head) yield* waitFor(owner, waiting);
		return yield* queue(head ? [] : waiting);
	});

const enqueue = (
	files: ChatFileStore.Interface,
	draft: PreparedPost,
	botIds: string[],
	waitingFor: string[],
) =>
	Effect.gen(function* () {
		const entry = yield* query((db) =>
			db
				.insert(queuedMessage)
				.values({
					chatId: draft.chatId,
					authorMemberId: draft.author.id,
					retryKey: draft.retryKey,
					content: draft.content,
					timeZone: draft.timeZone,
					replyToMessageId: draft.replyTo?.id,
					botIds,
					waitingFor,
				})
				.returning(),
		).pipe(Effect.flatMap(writtenRow("queued message")));
		return receipt(draft, { ...entry, files: yield* reserve(files, entry, draft.attachments) });
	});

const reserve = (
	files: ChatFileStore.Interface,
	entry: QueuedMessageRow,
	fileIds: readonly string[],
) =>
	files.attach({
		chatId: entry.chatId,
		queuedMessageId: entry.id,
		uploaderId: entry.authorMemberId,
		fileIds,
	});

/** Removing an entry also removes its uploads. Posted files have already moved to the message. */
export const remove = (entry: QueuedMessageRow) =>
	query((db) => db.delete(queuedMessage).where(eq(queuedMessage.id, entry.id))).pipe(Effect.asVoid);

export const edit = (
	files: ChatFileStore.Interface,
	entry: QueuedMessageRow,
	content: string,
	attachments: readonly string[] | undefined,
	botIds: string[],
) =>
	Effect.gen(function* () {
		yield* query((db) =>
			db
				.update(queuedMessage)
				.set({ content, botIds, revision: entry.revision + 1 })
				.where(eq(queuedMessage.id, entry.id)),
		);
		if (!attachments) return;
		yield* reserve(files, entry, attachments);
		yield* query((db) =>
			db
				.delete(chatFile)
				.where(and(eq(chatFile.queuedMessageId, entry.id), not(among(chatFile.id, attachments)))),
		);
	});

/** Change the oldest entry only, regardless of how many follow-ups are waiting. */
export const waitFor = (owner: Owner, waitingFor: string[]) =>
	query((db) => {
		const oldest = db
			.select({ id: queuedMessage.id })
			.from(queuedMessage)
			.where(ownedBy(owner))
			.orderBy(asc(queuedMessage.id))
			.limit(1);
		return db.update(queuedMessage).set({ waitingFor }).where(eq(queuedMessage.id, oldest));
	}).pipe(Effect.asVoid);

/** An abandoned helper may have been asked before the queue learned
 * about it. In that case the queue still waits for the asking turn. */
export const firstWaitingFor = (reply: ReplyEnd) =>
	Effect.gen(function* () {
		const keys = [Turns.TurnRequests.executionKey(reply)];
		if (reply._tag === "TurnAbandoned") {
			const [asking] = yield* query((db) =>
				db
					.select({
						chatId: turn.chatId,
						botId: turn.botId,
						triggerMessageId: turn.triggerMessageId,
					})
					.from(message)
					.innerJoin(turn, eq(turn.id, message.turnId))
					.where(eq(message.id, reply.triggerMessageId)),
			);
			if (asking) keys.push(Turns.TurnRequests.executionKey(asking));
		}
		return yield* query((db) =>
			db.query.queuedMessage.findFirst({
				where: { chatId: reply.chatId, RAW: (row) => arrayOverlaps(row.waitingFor, keys) },
				with: { files: orderedFiles },
			}),
		);
	});
