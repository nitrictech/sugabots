export * as WorkAdmission from "./work-admission.ts";

import { Context, Effect, Option } from "effect";
import type { Answering } from "../../authentication/turn-facts.ts";
import { Transaction } from "../../database/database.ts";
import { readCommittedTransaction } from "../../proofs/workspace-lock.ts";
import { Tier } from "../../tiers.ts";

/**
 * Whether a chat takes more turns and tool calls. Turns asks before it
 * admits work. The answer includes its project and any automation run it is
 * in. Supplied where the chat services are composed.
 */
export type Refusal = "chatUnavailable" | "automationEnded";

/** A turn not yet opened, by what it answers, or one opened, by its id alone: its chat is read from it. */
export type TurnWork = Answering | { readonly turnId: string };

export interface Interface {
	/**
	 * Why the turn or request `work` cannot take on work, if it does. The answer stands until
	 * the caller's transaction ends, so ask before locking the turn or tool
	 * call the work is admitted into.
	 */
	readonly refusal: (work: TurnWork) => Effect.Effect<Refusal | undefined, never, Transaction>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/WorkAdmission") {
	declare readonly [Tier]: "process";
}

const approvalTransaction: unique symbol = Symbol("ApprovalAdmission");

/** ApprovalAdmission records that its turn accepts work for the rest of the transaction. */
export interface ApprovalAdmission {
	readonly turnId: string;
	readonly [approvalTransaction]: Transaction["Service"];
}

/** underApprovalAdmission checks that the turn takes work before an approval write. */
export const underApprovalAdmission = <A, E, R>(
	work: { readonly turnId: string },
	body: (admitted: ApprovalAdmission | undefined) => Effect.Effect<A, E, R>,
) =>
	readCommittedTransaction(
		Effect.gen(function* () {
			const admission = yield* Service;
			const refused = yield* admission.refusal(work);
			const open = yield* Transaction;
			return yield* body(
				refused ? undefined : Object.freeze({ turnId: work.turnId, [approvalTransaction]: open }),
			);
		}),
	);

/** withApprovalAdmission runs a write after checking admission for its turn and transaction. */
export const withApprovalAdmission =
	(admitted: ApprovalAdmission, turnId: string) =>
	<A, E, R>(write: Effect.Effect<A, E, R>) =>
		Effect.gen(function* () {
			const open = yield* Effect.serviceOption(Transaction);
			if (
				admitted?.turnId !== turnId ||
				Option.isNone(open) ||
				admitted[approvalTransaction] !== open.value
			) {
				return yield* Effect.die(
					new Error("Approval admission does not belong to this turn and transaction"),
				);
			}
			return yield* write;
		});
