import type { DurableEventType, StreamEvent } from "@sugabots/contracts";
import { type SQLWrapper, sql } from "drizzle-orm";
import { index, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { json, stamp } from "../sql.ts";

export const CONTROL_EVENT_TYPES = [
	"reach.changed",
	"session.ended",
] as const satisfies readonly DurableEventType[];

export const isControlEvent = (type: SQLWrapper) =>
	sql`${type} in (${sql.join(
		CONTROL_EVENT_TYPES.map((type) => sql.raw(`'${type}'`)),
		sql`, `,
	)})`;

export const event = sqliteTable(
	"event",
	{
		// AUTOINCREMENT, so a pruned seq is never handed out again.
		seq: integer("seq").primaryKey({ autoIncrement: true }),
		stream: text("stream").notNull(),
		type: text("type").notNull(),
		payload: json<StreamEvent>("payload").notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		// Every read is "this stream, after this seq", in that order.
		index("event_stream_seq_idx").on(table.stream, table.seq),
		index("event_control_stream_seq_idx")
			.on(table.stream, table.seq)
			.where(isControlEvent(table.type)),
		// The nightly prune, which is the only query that ignores the stream.
		index("event_created_at_idx").on(table.createdAt),
	],
);

export const eventRetention = sqliteTable("event_retention", {
	stream: text("stream").primaryKey(),
	prunedThrough: integer("pruned_through").notNull(),
});
