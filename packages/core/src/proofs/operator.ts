import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { eq, inArray } from "drizzle-orm";
import { Effect } from "effect";
import { serverRoles } from "../accounts/server-roles.ts";
import { matchesActiveSession } from "../authentication/session.ts";
import { query, transaction } from "../database/database.ts";
import { session, user } from "../database/schema.ts";
import type { Principal } from "../principal.ts";
import { defineProof, type Named, named, type Proof } from "./proof.ts";

const permissions = {
	find: { user: ["get"] },
	signOut: { session: ["revoke"] },
	suspend: { user: ["ban"], session: ["revoke"] },
	reinstate: { user: ["ban"], session: ["revoke"] },
} as const;

type Action = keyof typeof permissions;

/** P is a signed-in Operator permitted to perform this action on T under the lock. */
export interface Operator<P, T, A extends Action = Action> extends Proof<"Operator", [P, T]> {
	readonly action: A;
	readonly target: Named<T, string>;
}

const OperatorProof = defineProof("Operator");

/** Recheck the session and role under lock, even if authentication read a cached cookie. */
export function asOperator<K extends Action, A, E, R>(
	principal: Principal,
	action: K,
	target: string,
	work: <P, T>(operator: Operator<P, T, K>) => Effect.Effect<A, E, R>,
) {
	if (principal._tag !== "UserSession" || principal.serverRole !== "operator")
		return Effect.fail(new ActionForbidden({ proof: "Operator" }));
	const changes = action !== "find";
	if (changes && principal.userId === target.toLowerCase())
		return Effect.fail(new ActionForbidden({ proof: "OtherUser" }));
	return transaction(
		Effect.gen(function* () {
			// Lock users in the same order before their sessions. Two Operators
			// can each be trying to sign out or suspend the other.
			const ids = changes ? [principal.userId, target] : [principal.userId];
			yield* query((db) =>
				db
					.select({ id: user.id })
					.from(user)
					.where(inArray(user.id, ids))
					.orderBy(user.id)
					.for(changes ? "update" : "share"),
			);
			const active = yield* matchesActiveSession(principal);
			const [current] = yield* query((db) =>
				db
					.select({ role: user.role })
					.from(session)
					.innerJoin(user, eq(user.id, session.userId))
					.where(active)
					.for("share"),
			);
			if (
				current?.role !== "operator" ||
				!serverRoles[current.role].authorize(permissions[action]).success
			) {
				return yield* new ActionForbidden({ proof: "Operator" });
			}
			return yield* named(principal, target, (actor, target) =>
				work(OperatorProof.prove([actor, target], { action, target })),
			);
		}),
	).pipe(
		Effect.tap(() =>
			changes
				? Effect.logInfo("An Operator changed a user's access").pipe(
						Effect.annotateLogs({ operatorId: principal.userId, action, userId: target }),
					)
				: Effect.void,
		),
	);
}
