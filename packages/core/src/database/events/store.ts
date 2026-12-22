export * as EventStore from "./store.ts";

import { createHash } from "node:crypto";
import type { DurableEventType, EventStream, StreamEvent } from "@sugabots/contracts";
import type { StreamCursor } from "@sugabots/contracts/operations/events";
import {
	and,
	asc,
	between,
	count,
	eq,
	getTableName,
	gt,
	gte,
	inArray,
	lt,
	lte,
	max,
	or,
	sql,
} from "drizzle-orm";
import { Context, Effect, Layer } from "effect";
import { processLayer, Tier } from "../../tiers.ts";
import { type Database, query, transaction } from "../database.ts";
import { CONTROL_EVENT_TYPES, event, eventRetention, isControlEvent } from "./sql.ts";

/** Durable events that streams read after a disconnect and while following. */
export interface Interface {
	/** Events on a stream after `since`, oldest first, at most `limit` of them. */
	replay(
		stream: EventStream,
		since: number,
		limit: number,
		signal?: AbortSignal,
	): Promise<Stored[]>;

	/**
	 * Events on several streams, each after its own `since` and, where it says,
	 * only of its `types`, oldest first across them all, at most `limit`.
	 * Within one stream events commit in the order of their `seq`, so a reader
	 * that moves each stream's `since` to the last event it read misses none;
	 * and an event committed before another was stored has the lower `seq`, so
	 * one read in this order is read before anything stored after it.
	 */
	following(feeds: ReadonlyArray<Feed>, limit: number, signal?: AbortSignal): Promise<StoredOn[]>;

	/** The starting cursor for each distinct stream, taken together before following them. */
	latest(
		streams: ReadonlyArray<EventStream>,
		signal?: AbortSignal,
	): Promise<Map<EventStream, StreamCursor>>;

	/**
	 * replayPage reads one stream's events through `page.through` if given. It returns
	 * undefined if the starting position is unusable or the first page's cursor
	 * misses more than `MAX_REPLAY_EVENTS` events in that range.
	 */
	replayPage(
		page: ReplayPage,
		limit: number,
		signal?: AbortSignal,
	): Promise<StoredOn[] | undefined>;

	/**
	 * Drops the oldest events stored before `before`, at most
	 * `PRUNE_BATCH_EVENTS` of them, and returns how many went. Removing the
	 * whole batch means more expired events may remain for another call.
	 */
	prune(before: Date): Promise<number>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/EventStore") {
	declare readonly [Tier]: "process";
}

export const make: Effect.Effect<Interface, never, Database> = Effect.gen(function* () {
	const context = yield* Effect.context<Database>();
	const runPromise = <A>(effect: Effect.Effect<A, never, Database>, signal?: AbortSignal) =>
		Effect.runPromiseWith(context)(effect, { signal });

	const following: Interface["following"] = async (feeds, limit, signal) => {
		if (feeds.length === 0) return [];
		return runPromise(readFeeds(feeds, limit), signal);
	};

	return {
		async replay(stream, since, limit, signal) {
			const rows = await following([{ stream, since }], limit, signal);
			return rows.map(({ seq, event }) => ({ seq, event }));
		},

		following,

		async latest(streams, signal) {
			if (streams.length === 0) return new Map();
			// One transaction, so every stream starts from the same commit.
			return runPromise(
				transaction(
					Effect.gen(function* () {
						const position = yield* sequencePosition;
						const starts = new Map<EventStream, StreamCursor>();
						for (const stream of new Set(streams)) {
							const boundary = yield* retentionBoundary(stream);
							const [last] = yield* query((db) =>
								db
									.select({ seq: max(event.seq) })
									.from(event)
									.where(and(eq(event.stream, stream), gte(event.seq, boundary))),
							);
							const seq = last?.seq ?? null;
							starts.set(stream, seq === null ? buildEmptyCursor(stream, position) : seq);
						}
						return starts;
					}),
				),
				signal,
			);
		},

		async replayPage(page, limit, signal) {
			const feed =
				"cursor" in page ? { stream: page.stream, since: afterCursor(page.cursor) } : page.feed;
			if (!Number.isSafeInteger(feed.since)) return undefined;
			return runPromise(
				transaction(
					Effect.gen(function* () {
						if (feed.since < (yield* retentionBoundary(feed.stream))) return undefined;
						if (!(yield* isValidReplayPosition(page))) return undefined;
						if ("cursor" in page && (yield* exceedsReplayLimit(feed, page.through))) {
							return undefined;
						}
						return yield* readFeeds([feed], limit, page.through);
					}),
				),
				signal,
			);
		},

		async prune(before) {
			return runPromise(transaction(pruneBatch(before)));
		},
	};
});

export const layer = processLayer(Layer.effect(Service, make));

export const MAX_REPLAY_EVENTS = 5_000;

/**
 * The most events one prune removes. Storage runs one transaction at a time,
 * so a backlog is cleared in pieces small enough not to hold up the requests
 * waiting behind them.
 */
export const PRUNE_BATCH_EVENTS = 1_000;

/**
 * Removes the oldest `PRUNE_BATCH_EVENTS` events stored before `before`,
 * ordered by `created_at` then `seq` so every step walks
 * `event_created_at_idx`, and moves each stream's retention boundary past the
 * newest event it lost.
 */
const pruneBatch = (before: Date) =>
	Effect.gen(function* () {
		const expired = lt(event.createdAt, before);
		const [last] = yield* query((db) =>
			db
				.select({ createdAt: event.createdAt, seq: event.seq })
				.from(event)
				.where(expired)
				.orderBy(asc(event.createdAt), asc(event.seq))
				.limit(1)
				.offset(PRUNE_BATCH_EVENTS - 1),
		);
		// Without a last row, fewer than a batch have expired and all of them go.
		// With one, the plain `lte` alone sets the index range: given beside the
		// cutoff, SQLite may take the cutoff's wider range instead.
		const batch =
			last === undefined
				? expired
				: and(
						lte(event.createdAt, last.createdAt),
						sql`(${event.createdAt}, ${event.seq}) <= (${last.createdAt.getTime()}, ${last.seq})`,
					);
		const [counted] = yield* query((db) =>
			db.select({ removed: count() }).from(event).where(batch),
		);
		const removed = counted?.removed ?? 0;
		if (removed === 0) return 0;
		// The `where` keeps SQLite from reading `on conflict` as part of the select.
		// The unary `+` stops SQLite grouping by walking every stream's index
		// instead of reading only the batch.
		yield* query((db) =>
			db.run(
				sql`insert into ${eventRetention} ("stream", "pruned_through")
					select ${event.stream}, max(${event.seq}) from ${event}
					where ${batch}
					group by +${event.stream}
					on conflict ("stream") do update
					set "pruned_through" = max("pruned_through", excluded."pruned_through")`,
			),
		);
		yield* query((db) => db.delete(event).where(batch));
		return removed;
	});

/**
 * The last `seq` handed out, which AUTOINCREMENT keeps in `sqlite_sequence`
 * and never hands out again, even once its row is pruned.
 */
const sequencePosition = Effect.map(
	query((db) =>
		db.all<{ position: number }>(
			sql`select "seq" as position from sqlite_sequence where "name" = ${getTableName(event)}`,
		),
	),
	([row]) => Number(row?.position ?? 0),
);

const retentionBoundary = (stream: EventStream) =>
	Effect.map(
		query((db) =>
			db
				.select({ prunedThrough: eventRetention.prunedThrough })
				.from(eventRetention)
				.where(eq(eventRetention.stream, stream)),
		),
		([row]) => row?.prunedThrough ?? 0,
	);

const hasEventOn = (stream: EventStream, seq: number) =>
	Effect.map(
		query((db) =>
			db
				.select({ seq: event.seq })
				.from(event)
				.where(and(eq(event.seq, seq), eq(event.stream, stream)))
				.limit(1),
		),
		(rows) => rows.length > 0,
	);

const isValidReplayPosition = (page: ReplayPage) =>
	Effect.gen(function* () {
		if ("feed" in page) return true;
		const { stream, cursor } = page;
		if (typeof cursor === "number") return yield* hasEventOn(stream, cursor);
		const position = afterCursor(cursor);
		if (cursor !== buildEmptyCursor(stream, position)) return false;
		if (position > (yield* sequencePosition)) return false;
		const boundary = yield* retentionBoundary(stream);
		const retained = yield* query((db) =>
			db
				.select({ seq: event.seq })
				.from(event)
				.where(and(eq(event.stream, stream), between(event.seq, boundary, position)))
				.limit(1),
		);
		return retained.length === 0;
	});

const exceedsReplayLimit = (feed: Feed, through: number | undefined) =>
	Effect.map(
		query((db) =>
			db
				.select({ seq: event.seq })
				.from(event)
				.where(
					and(
						eq(event.stream, feed.stream),
						gt(event.seq, feed.since),
						through === undefined ? undefined : lte(event.seq, through),
					),
				)
				.orderBy(asc(event.seq))
				.limit(1)
				.offset(MAX_REPLAY_EVENTS),
		),
		(rows) => rows.length > 0,
	);

/**
 * The first `limit` events on `feeds`, in `seq` order. Several streams are
 * read in one transaction, so none of them sees a commit the others missed.
 */
function readFeeds(
	feeds: readonly Feed[],
	limit: number,
	through?: number,
): Effect.Effect<StoredOn[], never, Database> {
	// Overlapping feeds on the same stream must still return each event once.
	const streams = [...Map.groupBy(feeds, (feed) => feed.stream)];
	const read = Effect.map(
		Effect.forEach(streams, ([stream, sameStream]) =>
			readStream(stream, sameStream, limit, through),
		),
		(batches) =>
			batches
				.flat()
				.sort((first, second) => first.seq - second.seq)
				.slice(0, limit),
	);
	return streams.length === 1 ? read : transaction(read);
}

const readStream = (
	stream: EventStream,
	feeds: readonly Feed[],
	limit: number,
	through: number | undefined,
) =>
	Effect.map(
		query((db) =>
			db
				.select({ seq: event.seq, payload: event.payload, createdAt: event.createdAt })
				.from(event)
				.where(
					and(
						eq(event.stream, stream),
						through === undefined ? undefined : lte(event.seq, through),
						or(...feeds.map(matchesFeed)),
					),
				)
				.orderBy(asc(event.seq))
				.limit(limit),
		),
		(rows) =>
			rows.map(
				({ seq, payload, createdAt }): StoredOn => ({
					seq,
					stream,
					event: payload,
					storedAtMillis: createdAt.getTime(),
				}),
			),
	);

function matchesFeed({ since, types }: Feed) {
	return and(gt(event.seq, since), typesInFeed(types));
}

/** afterCursor returns the sequence position to read after, including a cursor without a retained event. */
export function afterCursor(cursor: StreamCursor): number {
	return typeof cursor === "number" ? cursor : Number(cursor.split(".")[1]);
}

export function buildEmptyCursor(stream: EventStream, position: number): StreamCursor {
	return `empty.${position}.${createHash("sha256").update(stream).digest("hex")}`;
}

/** A durable event as it was stored, with the `seq` clients resume from. */
export interface Stored {
	seq: number;
	event: StreamEvent;
}

/** A stored event, the stream it is on, and when it was stored, in epoch milliseconds. */
export interface StoredOn extends Stored {
	stream: EventStream;
	storedAtMillis: number;
}

/** One stream to read, after `since`, and only `types` of its events where given. */
export interface Feed {
	readonly stream: EventStream;
	readonly since: number;
	readonly types?: ReadonlyArray<DurableEventType>;
}

/** The client's cursor for the first page, or the stream's read position for later pages. */
export type ReplayPage = (
	| {
			readonly stream: EventStream;
			readonly cursor: StreamCursor;
	  }
	| { readonly feed: Feed }
) & {
	readonly through?: number;
};

function typesInFeed(types: readonly DurableEventType[] | undefined) {
	if (types === undefined) return undefined;
	if (
		types.length === CONTROL_EVENT_TYPES.length &&
		CONTROL_EVENT_TYPES.every((type) => types.includes(type))
	) {
		return isControlEvent(event.type);
	}
	return inArray(event.type, [...types]);
}
