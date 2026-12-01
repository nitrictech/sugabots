import { and, inArray, ne, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query } from "../../database/database.ts";
import { type JoinedTurn, message } from "../../database/schema.ts";

/**
 * Records which messages joined the turn of `botId` on `triggerMessageId` so it
 * can answer them together, including unread steers handed on from another turn.
 */
export const recordJoins = (
	messageIds: readonly string[],
	{ botId, triggerMessageId }: JoinedTurn,
) => {
	const joined = sql`${JSON.stringify([{ botId, triggerMessageId }])}::jsonb`;
	return query((db) =>
		db
			.update(message)
			.set({ joinedTurns: sql`${message.joinedTurns} || ${joined}` })
			.where(
				and(
					inArray(message.id, messageIds),
					ne(message.id, triggerMessageId),
					sql`not (${message.joinedTurns} @> ${joined})`,
				),
			),
	).pipe(Effect.asVoid);
};
