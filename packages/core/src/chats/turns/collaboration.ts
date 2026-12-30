import type { RunState } from "@sugabots/contracts";
import {
	and,
	asc,
	desc,
	eq,
	inArray,
	not,
	notInArray,
	or,
	type SQL,
	type SQLWrapper,
	sql,
} from "drizzle-orm";
import { Effect } from "effect";
import type { Executor, QueryFailure } from "../../database/database.ts";
import {
	ACTIVE_TURN_STATUSES,
	automationRun,
	bot,
	type JoinedTurn,
	message,
	type TurnReason,
	turn,
} from "../../database/schema.ts";
import { botRemovalStarted } from "../../proofs/facts.ts";
import { heldInLane, scheduledTurns } from "./requests.ts";
import { uncertainFor } from "./uncertain-change.ts";

/**
 * What turns read of collaborations (GLOSSARY.md's "Collaboration"): a bot
 * asking another of its project's bots, its helper, for help by mentioning it
 * in a reply. The helper answers that reply, the **asking message**, in a turn
 * of its own (`collaboration`). Once every helper's turn has ended, the
 * asking bot takes one more turn on the asking message, its hand-back
 * (`hand_back`), which may ask again, and so on: each asking message is
 * written by the turn answering a member's message, a brief or a run, or by
 * a hand-back, whose own asking message is the one before it in the chain.
 */

/**
 * The bots already asked for help for the same member's message, brief or
 * run as the asking message `messageId`: those whose turns answer it or an
 * earlier asking message of its chain.
 */
export const botsAskedBefore = Effect.fn("Collaboration.botsAskedBefore")(function* (
	db: Executor,
	messageId: string,
) {
	const rows = yield* db.execute<{ bot_id: string }>(
		sql`with recursive asking (message_id, turn_id) as (
			select ${message.id}, ${message.turnId} from ${message} where ${message.id} = ${messageId}
			union all
			select earlier.id, earlier.turn_id
			from asking
			join ${turn} on ${turn.id} = asking.turn_id and ${turn.reason} = ${"hand_back" satisfies TurnReason}
			join ${message} as earlier on earlier.id = ${turn.triggerMessageId}
		)
		select distinct ${turn.botId} as bot_id from ${turn}
		where ${turn.reason} = ${"collaboration" satisfies TurnReason}
			and ${turn.triggerMessageId} in (select message_id from asking)`,
		"objects",
	);
	return new Set(rows.map((row) => row.bot_id));
});

/** The turn that wrote the message `messageId`, if a turn did. */
const turnThatWrote = (db: Executor, messageId: string) =>
	Effect.map(
		db
			.select({
				turnId: turn.id,
				chatId: turn.chatId,
				botId: turn.botId,
				triggerMessageId: turn.triggerMessageId,
				reason: turn.reason,
			})
			.from(message)
			.innerJoin(turn, eq(turn.id, message.turnId))
			.where(eq(message.id, messageId))
			.limit(1),
		([found]) => found,
	);

/** A turn, as `readingLimitOf` reads its limit. */
interface ReadingTurn {
	readonly turnId: string;
	readonly chatId: string;
	readonly botId: string;
	readonly triggerMessageId: string;
	readonly reason: TurnReason;
}

/**
 * How far the turn `reading` reads the chat (see `ReadingLimit`), so a
 * message someone else posts later can't steer it, even through its bot's
 * reply to it. A helper reads what the turn that asked it read, plus the
 * message that mentioned it: a member's message posted while that turn worked
 * must not reach the helper, which acts for the same asker or run. Any other
 * turn reads up to the latest among its trigger and its asker's messages that
 * joined it. A hand-back
 * reads what the turn that asked for help read, plus its helpers' replies to
 * the message that asked. A turn reads its asker's steers apart, as they reach
 * it. Undefined for a hand-back whose asking message no turn wrote, or with no
 * helper's turn on it, as when a migration moved its helpers' replies into the
 * chat, which reads it all.
 */
export const readingLimitOf = (
	db: Executor,
	reading: ReadingTurn,
): Effect.Effect<ReadingLimit | undefined, QueryFailure> =>
	Effect.gen(function* () {
		if (reading.reason === "collaboration") {
			const asking = yield* turnThatWrote(db, reading.triggerMessageId);
			const read =
				asking?.reason && asking.turnId !== reading.turnId
					? yield* readingLimitOf(db, { ...asking, reason: asking.reason })
					: undefined;
			if (!read) return readingUpTo(reading.triggerMessageId, reading.botId);
			return {
				...read,
				ownBotIds: [...read.ownBotIds, reading.botId],
				askingMessageIds: [...read.askingMessageIds, reading.triggerMessageId],
			};
		}
		if (reading.reason === "hand_back") {
			const asking = yield* turnThatWrote(db, reading.triggerMessageId);
			if (!asking?.reason || asking.turnId === reading.turnId) return undefined;
			// No helper's turn on the asking message, as when a migration moved
			// the helpers' replies into the chat: it reads them all.
			const [helper] = yield* db
				.select({ id: turn.id })
				.from(turn)
				.where(
					and(
						eq(turn.triggerMessageId, reading.triggerMessageId),
						eq(turn.reason, "collaboration"),
					),
				)
				.limit(1);
			if (!helper) return undefined;
			const read = yield* readingLimitOf(db, { ...asking, reason: asking.reason });
			return (
				read && {
					...read,
					askingMessageIds: [...read.askingMessageIds, reading.triggerMessageId],
					helpersOf: [...read.helpersOf, reading.triggerMessageId],
				}
			);
		}
		const [latest] = yield* latestAskingMessage(db, reading);
		return readingUpTo(latest?.id ?? reading.triggerMessageId, reading.botId);
	});

/** The last message the turn answers, which also sets its calendar. */
export function latestAskingMessage(db: Executor, reading: JoinedTurn & { chatId: string }) {
	const joined: JoinedTurn = { botId: reading.botId, triggerMessageId: reading.triggerMessageId };
	return db
		.select({ id: message.id, timeZone: message.timeZone })
		.from(message)
		.where(
			and(
				eq(message.chatId, reading.chatId),
				or(
					eq(message.id, reading.triggerMessageId),
					sql`${message.joinedTurns} @> ${JSON.stringify([joined])}::jsonb`,
				),
			),
		)
		.orderBy(desc(message.createdAt), desc(message.id))
		.limit(1);
}

/** Reading up to the message `upTo`, and the bot `botId`'s replies to what that covers. */
const readingUpTo = (upTo: string, botId: string): ReadingLimit => ({
	upTo,
	ownBotIds: [botId],
	askingMessageIds: [],
	helpersOf: [],
});

/**
 * How far a turn reads the chat: up to the message `upTo`, plus the replies
 * the bots `ownBotIds` wrote to what it reads (its own, and for a helper its
 * asker's), the asking messages `askingMessageIds` of the collaborations
 * behind it, and the helpers' replies to those in `helpersOf`: each asking
 * message a hand-back follows, back to the first.
 */
export interface ReadingLimit {
	readonly upTo: string;
	readonly ownBotIds: readonly string[];
	readonly askingMessageIds: readonly string[];
	readonly helpersOf: readonly string[];
}

/**
 * Whether the message `row` is within `limit`, as a condition for a query: no
 * later in its chat than `limit.upTo`, in the order the chat shows them; a
 * reply of one of `limit.ownBotIds` to a message no later than that; one of
 * `limit.askingMessageIds`; or a helper's reply to one of `limit.helpersOf`.
 */
export const withinReadingLimit = (
	row: { createdAt: SQLWrapper; id: SQLWrapper; authorBotId: SQLWrapper; turnId: SQLWrapper },
	limit: ReadingLimit,
) => {
	const upTo = sql`(select ${message.createdAt}, ${message.id} from ${message} where ${message.id} = ${limit.upTo})`;
	const helpers =
		limit.helpersOf.length > 0
			? sql`exists (
			select 1 from ${turn} as helping
			where helping.id = ${row.turnId}
				and helping.reason = ${"collaboration" satisfies TurnReason}
				and helping.trigger_message_id in (${uuidList(limit.helpersOf)})
		)`
			: sql`false`;
	const asking =
		limit.askingMessageIds.length > 0
			? sql`${row.id} in (${uuidList(limit.askingMessageIds)})`
			: sql`false`;
	return sql`((${row.createdAt}, ${row.id}) <= ${upTo}
		or ${asking}
		or (${row.authorBotId} in (${uuidList(limit.ownBotIds)}) and exists (
			select 1 from ${turn} as replying
			inner join ${message} as answered on answered.id = replying.trigger_message_id
			where replying.id = ${row.turnId}
				and (answered.created_at, answered.id) <= ${upTo}
		))
		or ${helpers})`;
};

/**
 * The helpers whose turns on the asking message `askingMessageId` ended
 * without replying, failed or interrupted, by name, for the hand-back to be
 * told: what members were told of a failure is `error`.
 */
export const helpersWithoutReply = Effect.fn("Collaboration.helpersWithoutReply")(function* (
	db: Executor,
	askingMessageId: string,
) {
	return yield* db
		.select({
			name: bot.name,
			handle: sql<string | null>`case when not ${bot.deleted} then ${bot.handle} end`,
			status: turn.status,
			error: turn.error,
		})
		.from(turn)
		.innerJoin(bot, eq(bot.id, turn.botId))
		.where(
			and(
				eq(turn.triggerMessageId, askingMessageId),
				eq(turn.reason, "collaboration"),
				inArray(turn.status, ["failed", "cancelled"]),
			),
		)
		.orderBy(asc(bot.name), asc(bot.id));
});

/** A member stopped this collaboration. No further helpers or hand-back can start. */
export const interruptedCollaboration = (askingMessageId: string) =>
	and(
		eq(turn.triggerMessageId, askingMessageId),
		eq(turn.reason, "collaboration"),
		eq(turn.askedByAutomation, false),
		eq(turn.endRequested, "interrupted"),
		// Removing one bot interrupts just its own turn, leaving its peers to answer.
		not(botRemovalStarted(turn.botId)),
	);

/**
 * Whether the bot `asking.botId` is owed its hand-back on its message
 * `asking.messageId` in the chat `asking.chatId`: some helper took a turn on
 * it, every helper asked on it has ended for good, and the hand-back has not
 * been asked for. Asked in the transaction that ends the last helper's turn,
 * so the hand-back's lane holds the chat busy from the moment nothing else
 * does, and an automation run can't settle in between.
 *
 * A helper has ended for good once its turn is done, cancelled, or failed
 * and not retrying; its lane, still held while its workflow finishes, then
 * counts for nothing. One with no turn yet is still to start while a lane
 * holds its request, other than `endedHelperBotId`'s: a helper whose turn
 * the caller's transaction gives up on before it opened, whose lane is held
 * until its workflow finishes. So is a retrying one, until its lane is free.
 */
export const handBackOwed = Effect.fn("Collaboration.handBackOwed")(function* (
	db: Executor,
	asking: { chatId: string; messageId: string; botId: string },
	endedHelperBotId: string | undefined,
) {
	const helperTurns = and(
		eq(turn.triggerMessageId, asking.messageId),
		eq(turn.reason, "collaboration"),
	);
	const endedForGood = (helperBotId: SQL) => sql`exists (
		select 1 from ${turn}
		where ${turn.triggerMessageId} = ${asking.messageId}
			and ${turn.botId}::text = ${helperBotId}
			and ${notInArray(turn.status, [...ACTIVE_TURN_STATUSES])}
			and not ${turn.retrying}
	)`;
	const [row] = yield* db.execute<{ owed: boolean }>(
		sql`select (
			exists (select 1 from ${turn} where ${helperTurns})
			and not exists (select 1 from ${turn} where ${interruptedCollaboration(asking.messageId)})
			and not exists (
				select 1 from ${turn}
				where ${helperTurns} and ${inArray(turn.status, [...ACTIVE_TURN_STATUSES])}
			)
			and not ${heldInLane(
				asking.chatId,
				{ triggerMessageId: asking.messageId, reason: "collaboration" },
				(helperBotId) =>
					and(
						sql`not ${endedForGood(helperBotId)}`,
						endedHelperBotId === undefined ? undefined : sql`${helperBotId} <> ${endedHelperBotId}`,
					),
			)}
			and not exists (
				select 1 from ${turn}
				where ${turn.triggerMessageId} = ${asking.messageId} and ${turn.botId} = ${asking.botId}
			)
			and not ${heldInLane(asking.chatId, { triggerMessageId: asking.messageId, reason: "hand_back" })}
		) as owed`,
		"objects",
	);
	return row?.owed ?? false;
});

/** What the released reply asked, including work that ended before its
 * own release. A stopped or uncertain reply pauses the queue. Peer helpers
 * are tracked independently and only the hand-back follows a helper. */
export const followUpQuestions = Effect.fn("Collaboration.followUpQuestions")(function* (
	db: Executor,
	released: JoinedTurn & { chatId: string },
) {
	const work = yield* db.execute<{ stopped: boolean; asking: string | null }>(
		sql`with recursive work as (
			select id, reason, trigger_message_id, status, retrying from ${turn}
			where ${turn.chatId} = ${released.chatId} and ${turn.botId} = ${released.botId}
				and ${turn.triggerMessageId} = ${released.triggerMessageId}
			union
			select child.id, child.reason, child.trigger_message_id, child.status, child.retrying
			from work
			left join ${message} as written on written.turn_id = work.id
			join ${turn} as child on child.trigger_message_id =
				case when work.reason = 'collaboration' then work.trigger_message_id else written.id end
			where child.reason = 'hand_back' or (work.reason <> 'collaboration' and child.reason = 'collaboration')
		)
		select case when work.status = 'done' then ${uncertainFor(sql`work.id`)}
				else work.status in ('failed', 'cancelled') and not work.retrying end as stopped,
			case when work.reason = 'collaboration' then work.trigger_message_id else written.id end as asking
		from work left join ${message} as written on written.turn_id = work.id`,
		"objects",
	);
	if (!work.length || work.some(({ stopped }) => stopped)) return null;
	return new Set(work.flatMap(({ asking }) => asking ?? []));
});

/**
 * The earliest message a turn in the chat `chatId` still answers, running,
 * waiting for approvals or to run again, or asked for in a lane, or the
 * trigger of a run still queued, whose first turn is yet to be asked for: what no
 * compaction may condense, or reach past, so a turn never reads later
 * messages condensed. A helper's and a hand-back's count as the turn that
 * asked for help, whose reading they follow, back through every hand-back
 * that asked again to the message that started them. Undefined when no turn
 * is to come.
 */
export const earliestAnsweredByTurnToCome = Effect.fn("Collaboration.earliestAnsweredByTurnToCome")(
	function* (db: Executor, chatId: string) {
		const [earliest] = yield* db.execute<{ id: string }>(
			sql`with recursive to_come(trigger_id) as (
				select ${turn.triggerMessageId} from ${turn}
				where ${turn.chatId} = ${chatId}
					and (${inArray(turn.status, [...ACTIVE_TURN_STATUSES])} or ${turn.retrying})
				union all
				select (payload->>'triggerMessageId')::uuid from (${scheduledTurns(chatId)}) as scheduled
				union all
				select ${message.id} from ${message}
				join ${automationRun} on ${automationRun.chatId} = ${message.chatId}
				where ${message.chatId} = ${chatId} and ${message.automationTrigger} is not null
					and ${automationRun.state} = ${"queued" satisfies RunState}
			), answered(id) as (
				select trigger_id from to_come
				union
				select asking.trigger_message_id
				from answered
				join ${message} as written on written.id = answered.id and written.author_bot_id is not null
				join ${turn} as asking on asking.id = written.turn_id
			)
			select ${message.id} as id
			from answered join ${message} on ${message.id} = answered.id
			order by ${message.createdAt}, ${message.id}
			limit 1`,
			"objects",
		);
		if (!earliest) return undefined;
		const [found] = yield* db
			.select({ id: message.id, createdAt: message.createdAt })
			.from(message)
			.where(eq(message.id, earliest.id))
			.limit(1);
		return found;
	},
);

const uuidList = (ids: readonly string[]) =>
	sql.join(
		ids.map((id) => sql`${id}::uuid`),
		sql`, `,
	);
