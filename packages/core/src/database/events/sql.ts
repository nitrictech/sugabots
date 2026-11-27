import type { DurableEventType, StreamEvent } from "@sugabots/contracts";
import { type SQLWrapper, sql } from "drizzle-orm";
import { bigint, bigserial, index, jsonb, pgTable, text } from "drizzle-orm/pg-core";
import { stamp } from "../sql.ts";

export const event = pgTable(
	"event",
	{
		seq: bigserial("seq", { mode: "number" }).primaryKey(),
		stream: text("stream").notNull(),
		type: text("type").notNull(),
		payload: jsonb("payload").$type<StreamEvent>().notNull(),
		createdAt: stamp("created_at"),
	},
	(table) => [
		// Every read is "this stream, after this seq", in that order.
		index("event_stream_seq_idx").on(table.stream, table.seq),
		// The nightly prune, which is the only query that ignores the stream.
		index("event_created_at_idx").on(table.createdAt),
	],
);

export const eventRetention = pgTable("event_retention", {
	stream: text("stream").primaryKey(),
	prunedThrough: bigint("pruned_through", { mode: "number" }).notNull(),
});
