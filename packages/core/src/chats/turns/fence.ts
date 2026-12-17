import { ResourceHidden, TurnEnded } from "@sugabots/contracts/errors/proofs";
import { TurnExecutionSuperseded } from "@sugabots/contracts/errors/turns";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { type Database, query } from "../../database/database.ts";
import { ACTIVE_TURN_STATUSES, placedChat, turn } from "../../database/schema.ts";
import type { Principal } from "../../principal.ts";
import { type RunsTurn, turnHasAccess } from "../../proofs/runs-turn.ts";

/**
 * A workflow that resumes elsewhere takes over by incrementing the
 * execution number. Only that execution can finish or clean up the turn.
 */
export const currentExecution = (proof: FencedProof) =>
	and(
		eq(turn.id, proof.turn.value),
		inArray(turn.status, [...ACTIVE_TURN_STATUSES]),
		eq(turn.executionNumber, proof.execution),
	);

/** Cleanup can still end a revoked turn. Content writes cannot pass this check. */
export const fenced = (proof: FencedProof) =>
	and(currentExecution(proof), sql`${turn.endRequested} is distinct from 'lost_reach'`);

export type FencedProof = Pick<RunsTurn<unknown, unknown>, "execution"> & {
	readonly turn: { readonly value: string };
};

export const executionFence = (turnId: string, execution: number): FencedProof => ({
	turn: { value: turnId },
	execution,
});

export type FenceRefusal = ResourceHidden | TurnEnded | TurnExecutionSuperseded;

/**
 * A turn can end, lose access, or be taken over by another execution.
 */
export const fenceRefusal = (runsTurn: FencedProof) =>
	Effect.gen(function* (): Effect.fn.Return<FenceRefusal, never, Database> {
		const [found] = yield* query((db) =>
			db
				.select({
					status: turn.status,
					endRequested: turn.endRequested,
					executionNumber: turn.executionNumber,
				})
				.from(turn)
				.where(eq(turn.id, runsTurn.turn.value))
				.limit(1),
		);
		const active = found && (ACTIVE_TURN_STATUSES as readonly string[]).includes(found.status);
		if (!active) return new TurnEnded();
		if (found.executionNumber !== runsTurn.execution) return new TurnExecutionSuperseded();
		if (found.endRequested === "lost_reach") return new ResourceHidden({ resource: "turn" });
		return new TurnEnded();
	});

/**
 * Passes the fence for a write `runsTurn` guards, in the write's own
 * transaction: locks the turn's row until the transaction ends, for update
 * when the write changes the turn itself and for share otherwise, so ending
 * or resuming the turn waits for the write, and a write after either finds
 * the fence closed and writes nothing.
 */
export const holdRunningTurn = (runsTurn: FencedProof, lock: "update" | "share") =>
	Effect.gen(function* () {
		const [held] = yield* query((db) =>
			db.select({ id: turn.id }).from(turn).where(fenced(runsTurn)).limit(1).for(lock),
		);
		if (!held) return yield* Effect.fail(yield* fenceRefusal(runsTurn));
	});

/** Reject a write proved before removal or a request to stop. */
export const holdTurnForToolWrite = (
	proof: FencedProof,
	status?: "running",
	lock: "share" | "update" = "share",
) =>
	Effect.gen(function* () {
		const [held] = yield* query((db) =>
			db
				.select({ id: turn.id })
				.from(turn)
				.innerJoin(placedChat, eq(placedChat.id, turn.chatId))
				.where(
					and(
						currentExecution(proof),
						isNull(turn.endRequested),
						status && eq(turn.status, status),
						turnHasAccess(),
					),
				)
				.limit(1)
				.for(lock, { of: turn }),
		);
		if (!held) return yield* Effect.fail(yield* fenceRefusal(proof));
	});

export const holdTurnOf = (principal: Principal, lock: "share" | "update" = "share") =>
	principal._tag === "BotForAsker" || principal._tag === "AutomationRun"
		? holdTurnForToolWrite(
				executionFence(principal.turn, principal.executionNumber),
				undefined,
				lock,
			)
		: Effect.void;
