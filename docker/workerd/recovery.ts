import { Turn, TurnActivities } from "@sugabots/bot-loop/turn.workflow";
import { Turns } from "@sugabots/core/chats/turns/turns";
import { query, transaction } from "@sugabots/core/database/database";
import { ACTIVE_TURN_STATUSES, turn } from "@sugabots/core/database/schema";
import { Lanes } from "@sugabots/core/workflows/lanes";
import { and, asc, eq, gt, inArray, isNotNull, lt, ne, or, sql } from "drizzle-orm";
import { EffectDrizzleQueryError } from "drizzle-orm/effect-core";
import { Cause, Effect, Exit, Option, Schedule, Schema } from "effect";
import { isSqlError } from "effect/sql/SqlError";
import { WorkflowEngine } from "effect/workflow";

// PostgreSQL reports shutdown during a query as an administrative error.
// The driver classifies that separately from a failed connection attempt.
function disconnected(cause: Cause.Cause<unknown>) {
	const defect = Cause.squash(cause);
	const error =
		defect instanceof EffectDrizzleQueryError && Cause.isCause(defect.cause)
			? Cause.squash(defect.cause)
			: defect;
	if (!isSqlError(error)) return false;
	if (error.isRetryable) return true;
	const pg = error.reason.cause;
	return (
		pg instanceof Error &&
		"code" in pg &&
		(pg.code === "57P01" || pg.code === "57P02" || pg.code === "57P03" || pg.code === "53300")
	);
}

// The adapter keeps the in-flight attempt pending in SQLite under its guard
// alarm, including through a hard stop. Let it stay pending while PostgreSQL
// is down. Use this only to build the services for a wake and to authenticate
// (which fences older principals on every attempt). A refusal still follows
// the normal unauthenticated path. Never retry the body or a tool call here.
export const retryConnection = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
	effect.pipe(
		Effect.catchCause(Effect.fail),
		Effect.retry({ while: disconnected, schedule: Schedule.spaced("2 seconds") }),
		Effect.catch(Effect.failCause),
	);

const active = or(inArray(turn.status, [...ACTIVE_TURN_STATUSES]), eq(turn.retrying, true));

// The lane engine must not hand off a failed execution ahead of its ending.
// A failure before a turn opened, or after it ended, needs no such repair.
export const needsEnding = (executionId: string) =>
	query((db) =>
		db
			.select({ id: turn.id })
			.from(turn)
			.where(and(eq(turn.executionId, executionId), active))
			.limit(1),
	).pipe(Effect.map((rows) => rows.length !== 0));

const BATCH_SIZE = 8;
// Opening an object just to poll it replays a pending attempt after a
// restart. Leave recent model requests to the adapter's one-minute guard
// unless a member has asked the turn to stop.
const readyToCheck = or(
	ne(turn.status, "running"),
	isNotNull(turn.endRequested),
	lt(turn.updatedAt, sql`now() - interval '1 minute'`),
);

// Approval waits may own no lane and have no signals left. Walk the active
// turns independently of both, with a bounded number of object reads per
// sweep. Don't hold a database transaction open across a poll.
export const findFailures = (after: string | undefined) =>
	Effect.gen(function* () {
		const engine = yield* WorkflowEngine.WorkflowEngine;
		const rows = yield* query((db) =>
			db
				.select({ id: turn.id, executionId: turn.executionId })
				.from(turn)
				.where(
					and(
						active,
						readyToCheck,
						isNotNull(turn.executionId),
						after ? gt(turn.id, after) : undefined,
					),
				)
				.orderBy(asc(turn.id))
				.limit(BATCH_SIZE),
		);
		const failed = yield* Effect.forEach(
			rows,
			({ executionId }) =>
				Effect.gen(function* () {
					if (!executionId) return;
					const result = yield* engine.poll(Turn, executionId).pipe(
						Effect.timeout("5 seconds"),
						Effect.catchCause((cause) =>
							Effect.logWarning("Could not check the turn execution", { executionId }, cause).pipe(
								Effect.as(Option.none()),
							),
						),
					);
					return Option.isSome(result) &&
						result.value._tag === "Complete" &&
						Exit.isFailure(result.value.exit)
						? executionId
						: undefined;
				}),
			{ concurrency: 4 },
		);
		return {
			failed: failed.filter((id) => id !== undefined),
			after: rows.length === BATCH_SIZE ? rows.at(-1)?.id : undefined,
		};
	});

// Recheck ownership after the poll. The ordinary failure activity honors
// cancellations, ends unfinished calls and emits the member's reply event.
// Commit it together with the fenced handoff (or removal from the queue).
export const endFailedTurn = (executionId: string) =>
	transaction(
		Effect.gen(function* () {
			const [owned] = yield* query((db) =>
				db
					.select({
						chatId: turn.chatId,
						botId: turn.botId,
						triggerMessageId: turn.triggerMessageId,
						askerId: turn.askerId,
						reason: turn.reason,
					})
					.from(turn)
					.where(and(eq(turn.executionId, executionId), active))
					.for("update"),
			);
			if (!owned) return;
			const request = yield* Schema.decodeUnknownEffect(Turns.TurnRequests.TurnRequest)(owned).pipe(
				Effect.orDie,
			);
			if (Lanes.executionId(Turn, request) !== executionId)
				return yield* Effect.die(new Error("Unexpected turn execution ID"));
			const activities = yield* TurnActivities;
			const lanes = yield* Lanes.Service;
			yield* activities.abandon(request);
			yield* lanes.release({ key: Turns.TurnRequests.turnLane(request), executionId });
			yield* activities.announceReleased(request);
		}),
	).pipe(
		// Keep the other turns in this batch repairable if one ending fails.
		Effect.catchCause((cause) =>
			Effect.logError("Could not record the failed turn", { executionId }, cause),
		),
	);
