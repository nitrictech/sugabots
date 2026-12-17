import { and, inArray, ne, not, type SQLWrapper, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query } from "../../database/database.ts";
import { type JoinedTurn, message } from "../../database/schema.ts";
import { outerColumn } from "../../database/sql.ts";

/** Whether the `joinedTurns` list names the turn of `botId` on `triggerMessageId`. */
export const namesJoinedTurn = (joinedTurns: SQLWrapper, { botId, triggerMessageId }: JoinedTurn) =>
	sql<boolean>`exists (
		select 1 from json_each(${outerColumn(joinedTurns)}) as joined
		where joined.value ->> 'botId' = ${botId}
			and joined.value ->> 'triggerMessageId' = ${triggerMessageId}
	)`.mapWith(Boolean);

/**
 * Records which messages joined the turn of `botId` on `triggerMessageId` so it
 * can answer them together, including unread steers handed on from another turn.
 */
export const recordJoins = (messageIds: readonly string[], joined: JoinedTurn) =>
	query((db) =>
		db
			.update(message)
			.set({
				joinedTurns: sql`json_insert(${message.joinedTurns}, '$[#]', json(${JSON.stringify({
					botId: joined.botId,
					triggerMessageId: joined.triggerMessageId,
				})}))`,
			})
			.where(
				and(
					inArray(message.id, messageIds),
					ne(message.id, joined.triggerMessageId),
					not(namesJoinedTurn(message.joinedTurns, joined)),
				),
			),
	).pipe(Effect.asVoid);
