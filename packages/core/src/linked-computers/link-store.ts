import { createHash } from "node:crypto";
import {
	LINKED_COMPUTER_PING_INTERVAL_MS,
	linkedComputerCloseCodes,
} from "@sugabots/contracts/linked-computers";
import {
	and,
	eq,
	exists,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	or,
	type SQL,
	sql,
} from "drizzle-orm";
import { Effect } from "effect";
import { query, transaction, writtenRow } from "../database/database.ts";
import { outerColumn } from "../database/sql.ts";
import { session } from "../workspaces/sql.ts";
import {
	linkedComputer,
	linkedComputerRequest,
	linkedComputerResponseFrame,
	type RequestPayload,
	type ResponseFrame,
} from "./sql.ts";

export const NOTIFY_CHANNEL = "sugabots_linked_computers";
const MAX_LINK_AGE_MS = 30 * 60_000;
const MAX_LINK_AGE_JITTER_MS = 2 * 60_000;
const LINK_LEASE_MS = 3 * LINKED_COMPUTER_PING_INTERVAL_MS;
const REQUEST_RETENTION_MS = 5 * 60_000;
const MAX_BATCH_FRAMES = 16;
const MAX_BATCH_BYTES = 1024 * 1024;
const now = sql`clock_timestamp()`;
const milliseconds = (value: number | SQL) => sql`(${value}) * interval '1 millisecond'`;

export const tokenDigest = (token: string) => createHash("sha256").update(token).digest("hex");

export const notify = (id: string) =>
	query((db) => db.execute(sql`select pg_notify(${NOTIFY_CHANNEL}, ${id})`));

function sessionIsActive(sessionId: typeof linkedComputer.linkSessionId) {
	return sql<boolean>`exists (
		select from ${session} where ${session.id} = ${outerColumn(sessionId)}
		and ${session.memberId} = ${outerColumn(linkedComputer.memberId)}
		and ${session.expiresAt} > ${now}
	)`;
}

// Derive a stable offset for each link so links opened together rotate at different times.
const linkAgeLimitMs = sql`${MAX_LINK_AGE_MS} - abs(
	hashtextextended(${linkedComputer.generation}::text, 0) % ${MAX_LINK_AGE_JITTER_MS}::bigint
)`;
const withinMaxAge = gt(linkedComputer.openedAt, sql`${now} - ${milliseconds(linkAgeLimitMs)}`);
const heardRecently = gt(linkedComputer.lastSeenAt, sql`${now} - ${milliseconds(LINK_LEASE_MS)}`);

export const isOnline = sql<boolean>`coalesce(
	${isNotNull(linkedComputer.generation)} and ${heardRecently}
	and ${sessionIsActive(linkedComputer.linkSessionId)}, false
)`;

export interface Link {
	readonly linkedComputerId: string;
	readonly memberId: string;
	readonly sessionId: string;
	readonly holderProcessId: string;
	readonly generation: string;
}

export const open = (token: string, holderProcessId: string, generation: string) =>
	transaction(
		Effect.gen(function* () {
			const [row] = yield* query((db) =>
				db
					.select({
						id: linkedComputer.id,
						memberId: linkedComputer.memberId,
						sessionId: linkedComputer.tokenSessionId,
					})
					.from(linkedComputer)
					.where(eq(linkedComputer.tokenDigest, tokenDigest(token)))
					.for("update"),
			);
			if (!row?.memberId || !row.sessionId) return linkedComputerCloseCodes.tokenRefused;

			// Check expiry after acquiring the row lock, which serializes token consumption and replacement.
			const [state] = yield* query((db) =>
				db
					.select({
						fresh: sql<boolean>`${linkedComputer.tokenExpiresAt} > ${now}`,
						active: sessionIsActive(linkedComputer.tokenSessionId),
					})
					.from(linkedComputer)
					.where(eq(linkedComputer.id, row.id)),
			);
			if (!state?.fresh) return linkedComputerCloseCodes.tokenRefused;
			if (!state.active) return linkedComputerCloseCodes.signedOut;

			yield* query((db) =>
				db
					.update(linkedComputer)
					.set({
						tokenDigest: null,
						tokenExpiresAt: null,
						tokenSessionId: null,
						linkSessionId: row.sessionId,
						holderProcessId,
						generation,
						openedAt: now,
						lastSeenAt: now,
						// The app's tools may have changed while it was offline.
						toolsListedAt: null,
					})
					.where(eq(linkedComputer.id, row.id)),
			);
			yield* notify(row.id);
			return {
				linkedComputerId: row.id,
				memberId: row.memberId,
				sessionId: row.sessionId,
				holderProcessId,
				generation,
			} satisfies Link;
		}),
	);

const matches = (link: Link) =>
	and(
		eq(linkedComputer.id, link.linkedComputerId),
		eq(linkedComputer.holderProcessId, link.holderProcessId),
		eq(linkedComputer.generation, link.generation),
	);

export const status = (link: Link) =>
	query((db) =>
		db
			.select({
				generation: linkedComputer.generation,
				active: sessionIsActive(linkedComputer.linkSessionId),
				withinMaxAge: sql<boolean>`${withinMaxAge}`,
				heardRecently: sql<boolean>`${heardRecently}`,
			})
			.from(linkedComputer)
			.where(eq(linkedComputer.id, link.linkedComputerId)),
	).pipe(
		Effect.map(([row]) => {
			if (!row) return linkedComputerCloseCodes.forgotten;
			if (row.generation !== link.generation) return linkedComputerCloseCodes.replaced;
			if (!row.active) return linkedComputerCloseCodes.signedOut;
			if (!row.heardRecently) return linkedComputerCloseCodes.expired;
			return row.withinMaxAge ? "accepting" : "draining";
		}),
	);

export const heardFrom = (link: Link) =>
	query((db) =>
		db
			.update(linkedComputer)
			.set({ lastSeenAt: now })
			.where(and(matches(link), heardRecently)),
	);

/**
 * Makes the next turn list the linked computer's tools again. Its last tools
 * are kept, for while it is offline.
 */
export const markListingStale = (link: Link) =>
	query((db) =>
		db
			.update(linkedComputer)
			.set({ toolsListedAt: null })
			.where(and(matches(link), isNotNull(linkedComputer.toolsListedAt))),
	);

export const close = (link: Link) =>
	query((db) =>
		db
			.update(linkedComputer)
			.set({
				linkSessionId: null,
				holderProcessId: null,
				generation: null,
				openedAt: null,
			})
			.where(matches(link)),
	);

export const submit = (
	linkedComputerId: string,
	payload: RequestPayload,
	claimMs: number,
	finishMs: number,
) =>
	transaction(
		Effect.gen(function* () {
			const row = yield* query((db) =>
				db
					.insert(linkedComputerRequest)
					.values({
						linkedComputerId,
						payload,
						claimBy: sql`${now} + ${milliseconds(claimMs)}`,
						finishBy: sql`${now} + ${milliseconds(finishMs)}`,
						expiresAt: sql`${now} + ${milliseconds(finishMs + REQUEST_RETENTION_MS)}`,
					})
					.returning({ id: linkedComputerRequest.id }),
			).pipe(Effect.flatMap(writtenRow("linked_computer_request")));
			yield* notify(linkedComputerId);
			return row;
		}),
	);

export const cancel = (id: string, linkedComputerId: string) =>
	transaction(
		Effect.gen(function* () {
			yield* query((db) =>
				db
					.update(linkedComputerRequest)
					.set({ cancelledAt: now })
					.where(and(eq(linkedComputerRequest.id, id), isNull(linkedComputerRequest.cancelledAt))),
			);
			yield* notify(linkedComputerId);
		}),
	);

export const claim = (link: Link, limit: number) =>
	transaction(
		Effect.gen(function* () {
			const pending = and(
				eq(linkedComputerRequest.linkedComputerId, link.linkedComputerId),
				isNull(linkedComputerRequest.claimedByGeneration),
				isNull(linkedComputerRequest.cancelledAt),
				gt(linkedComputerRequest.claimBy, now),
			);
			// Serialize claims with link replacement and forgetting. A request stays
			// claimed by its first generation even if that link disappears.
			const [held] = yield* query((db) =>
				db
					.select({ id: linkedComputer.id })
					.from(linkedComputer)
					.where(
						and(
							matches(link),
							isOnline,
							withinMaxAge,
							exists(
								db
									.select({ id: linkedComputerRequest.id })
									.from(linkedComputerRequest)
									.where(pending),
							),
						),
					)
					.for("update"),
			);
			if (!held) return [];
			return yield* query((db) =>
				db
					.update(linkedComputerRequest)
					.set({ claimedByGeneration: link.generation })
					.where(
						and(
							pending,
							inArray(
								linkedComputerRequest.id,
								db
									.select({ id: linkedComputerRequest.id })
									.from(linkedComputerRequest)
									.where(pending)
									.orderBy(linkedComputerRequest.claimBy)
									.limit(limit),
							),
							exists(
								db
									.select({ id: linkedComputer.id })
									.from(linkedComputer)
									.where(and(matches(link), isOnline, withinMaxAge)),
							),
						),
					)
					.returning({ id: linkedComputerRequest.id, payload: linkedComputerRequest.payload }),
			);
		}),
	);

export const cancelled = (link: Link) =>
	query((db) =>
		db
			.select({ id: linkedComputerRequest.id })
			.from(linkedComputerRequest)
			.where(
				and(
					eq(linkedComputerRequest.claimedByGeneration, link.generation),
					or(isNotNull(linkedComputerRequest.cancelledAt), lt(linkedComputerRequest.finishBy, now)),
				),
			),
	);

export const append = (link: Link, frame: ResponseFrame) =>
	transaction(
		Effect.gen(function* () {
			const [request] = yield* query((db) =>
				db
					.select({ id: linkedComputerRequest.id })
					.from(linkedComputerRequest)
					.where(
						and(
							eq(linkedComputerRequest.id, frame.id),
							eq(linkedComputerRequest.claimedByGeneration, link.generation),
							isNull(linkedComputerRequest.cancelledAt),
							gt(linkedComputerRequest.finishBy, now),
							exists(
								db
									.select({ id: linkedComputer.id })
									.from(linkedComputer)
									.where(and(matches(link), isOnline))
									.for("share"),
							),
						),
					)
					.for("update"),
			);
			if (!request) return false;
			yield* query((db) =>
				db.insert(linkedComputerResponseFrame).values({ requestId: request.id, frame }),
			);
			yield* notify(request.id);
			return true;
		}),
	);

export const framesAfter = (id: string, sequence: bigint) =>
	query((db) => {
		const batch = db
			.select({
				sequence: linkedComputerResponseFrame.sequence,
				frame: linkedComputerResponseFrame.frame,
				bytes: sql<number>`sum(octet_length(${linkedComputerResponseFrame.frame}::text))
					over (order by ${linkedComputerResponseFrame.sequence})`.as("batch_bytes"),
				position:
					sql<number>`row_number() over (order by ${linkedComputerResponseFrame.sequence})`.as(
						"batch_position",
					),
			})
			.from(linkedComputerResponseFrame)
			.where(
				and(
					eq(linkedComputerResponseFrame.requestId, id),
					gt(linkedComputerResponseFrame.sequence, sequence),
				),
			)
			.orderBy(linkedComputerResponseFrame.sequence)
			.limit(MAX_BATCH_FRAMES)
			.as("batch");
		return (
			db
				.select({ sequence: batch.sequence, frame: batch.frame })
				.from(batch)
				// Always deliver at least one frame, even when a single frame exceeds the batch target.
				.where(or(lte(batch.bytes, MAX_BATCH_BYTES), eq(batch.position, 1)))
				.orderBy(batch.sequence)
		);
	});

export const requestState = (id: string) =>
	query((db) =>
		db
			.select({
				claimed: isNotNull(linkedComputerRequest.claimedByGeneration),
				claimIsOnline: isOnline,
				waitingForClaim: gt(linkedComputerRequest.claimBy, now),
				waitingForEnd: gt(linkedComputerRequest.finishBy, now),
			})
			.from(linkedComputerRequest)
			.leftJoin(
				linkedComputer,
				and(
					eq(linkedComputer.id, linkedComputerRequest.linkedComputerId),
					eq(linkedComputer.generation, linkedComputerRequest.claimedByGeneration),
				),
			)
			.where(eq(linkedComputerRequest.id, id)),
	).pipe(Effect.map(([row]) => row));

/** A caller may retry only if it closes the unclaimed row before any claim commits. */
export const expireUnclaimed = (id: string) =>
	query((db) =>
		db
			.update(linkedComputerRequest)
			.set({ cancelledAt: now })
			.where(
				and(
					eq(linkedComputerRequest.id, id),
					isNull(linkedComputerRequest.claimedByGeneration),
					lte(linkedComputerRequest.claimBy, now),
				),
			)
			.returning({ id: linkedComputerRequest.id }),
	).pipe(Effect.map((rows) => rows.length > 0));

export const sweep = query((db) =>
	db.delete(linkedComputerRequest).where(lt(linkedComputerRequest.expiresAt, now)),
);
