export * as ApprovalWithdrawals from "./approval-withdrawals.ts";

import { APPROVAL_LIFETIME_DAYS } from "@sugabots/contracts";
import { and, asc, eq, inArray, isNotNull, isNull, not, or, type SQL, sql } from "drizzle-orm";
import { Context, DateTime, Duration, Effect, Layer } from "effect";
import { type Database, query, transaction } from "../../database/database.ts";
import { ACTIVE_TURN_STATUSES, chat, placedChat, toolCall, turn } from "../../database/schema.ts";
import type { DoesStoredWork } from "../../proofs/does-stored-work.ts";
import { lostTurnSource, turnHasAccess } from "../../proofs/runs-turn.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { awaitsDecisions } from "./lifecycle.ts";
import { TurnSignals } from "./signals.ts";
import { TurnStore } from "./store.ts";

export interface Interface {
	readonly afterAccessChange: <P, W>(
		lock: HoldsWorkspaceLock<P, W>,
	) => Effect.Effect<void, never, Database>;
	readonly expire: <P, X>(
		work: DoesStoredWork<P, X, "approvalExpiry">,
	) => Effect.Effect<void, never, Database>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/ApprovalWithdrawals",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const turns = yield* TurnStore.Service;
	const signals = yield* TurnSignals.Service;

	return Service.of({
		afterAccessChange: (lock) =>
			Effect.gen(function* () {
				const affected = yield* query((db) =>
					db
						.select({ id: turn.id })
						.from(turn)
						.innerJoin(placedChat, eq(placedChat.id, turn.chatId))
						.where(
							and(
								eq(placedChat.workspaceId, lock.workspace.value),
								or(inArray(turn.status, [...ACTIVE_TURN_STATUSES]), eq(turn.retrying, true)),
								isNotNull(turn.admission),
								sql`${turn.endRequested} is distinct from 'lost_reach'`,
								or(not(turnHasAccess()), lostTurnSource()),
							),
						)
						.orderBy(asc(turn.botId), asc(turn.id))
						.for("update", { of: turn }),
				);
				for (const { id } of affected) {
					const { executionToTell } = yield* turns.interrupt(id, "lost_reach");
					if (executionToTell) yield* signals.cancel(executionToTell);
				}
			}),
		expire: (work) =>
			Effect.gen(function* () {
				const condition = and(
					eq(toolCall.approvalId, work.id.value),
					eq(chat.workspaceId, work.workspace),
				);
				const [due] = yield* dueApprovals(condition);
				if (!due) return;
				yield* transaction(
					Effect.gen(function* () {
						const [waiting] = yield* query((db) =>
							db
								.select({
									status: turn.status,
									endRequested: turn.endRequested,
									executionId: turn.executionId,
								})
								.from(turn)
								.where(eq(turn.id, due.turnId))
								.for("update"),
						);
						if (
							!waiting?.executionId ||
							!awaitsDecisions(waiting) ||
							!(yield* dueApprovals(condition)).length
						)
							return;
						yield* turns.interrupt(due.turnId, "approval_expired");
						yield* signals.cancel(waiting.executionId);
					}),
				);
			}),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));
export const layer = layerNoDeps.pipe(Layer.provide(TurnStore.layer));

const APPROVAL_LIFETIME = Duration.days(APPROVAL_LIFETIME_DAYS);
const EXPIRY_BATCH_SIZE = 100;

export const approvalCutoff = DateTime.now.pipe(
	Effect.map((now) => DateTime.toDateUtc(DateTime.subtractDuration(now, APPROVAL_LIFETIME))),
);

/** The oldest pending approvals whose decision window has elapsed, optionally narrowed to one subject. */
export const dueApprovals = (condition?: SQL) =>
	Effect.gen(function* () {
		const cutoff = yield* approvalCutoff;
		const askedAt = sql`coalesce(${toolCall.approvalAskedAt}, ${toolCall.startedAt})`;
		return yield* query((db) =>
			db
				.select({ id: toolCall.approvalId, turnId: toolCall.turnId, workspace: chat.workspaceId })
				.from(toolCall)
				.innerJoin(turn, eq(turn.id, toolCall.turnId))
				.innerJoin(chat, eq(chat.id, turn.chatId))
				.where(
					and(
						eq(turn.status, "waiting"),
						isNull(turn.endRequested),
						eq(toolCall.approvalStatus, "pending"),
						sql`${askedAt} <= ${cutoff}`,
						condition,
					),
				)
				.orderBy(askedAt, toolCall.id)
				.limit(EXPIRY_BATCH_SIZE),
		);
	});
