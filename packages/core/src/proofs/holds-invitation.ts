import type { AssignableWorkspaceRole } from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, gt, sql } from "drizzle-orm";
import { Effect } from "effect";
import type { Accounts } from "../accounts/accounts.ts";
import { query } from "../database/database.ts";
import { invitation, user } from "../database/schema.ts";
import { isUuid } from "../ids/ids.ts";
import type { Principal } from "../principal.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import type { HoldsWorkspaceLock } from "./workspace-lock.ts";

/**
 * The pending invitation I is addressed to P's email, verified when required.
 * P can answer it before joining the workspace. Recheck the invitation under
 * the workspace lock and hide it if another user, a different workspace or an
 * expired invitation is involved.
 */
export interface HoldsInvitation<P, I> extends Proof<"HoldsInvitation", [P, I]> {
	readonly principal: Named<P, Principal>;
	readonly invitation: Named<I, string>;
	/** The user who can join by accepting this invitation. */
	readonly userId: string;
	/** The workspace it invites P to, which services take from here. */
	readonly workspace: string;
	readonly role: AssignableWorkspaceRole;
}

const HoldsInvitationProof = defineProof("HoldsInvitation");

export const proveHoldsInvitation = <P, W, I>(
	lock: HoldsWorkspaceLock<P, W>,
	invitationId: Named<I, string>,
	accounts: Pick<Accounts.Interface, "requireEmailVerification">,
) =>
	Effect.gen(function* () {
		const { principal } = lock;
		const hidden = new ResourceHidden({ resource: "invitation" });
		const acting = principal.value;
		const id = invitationId.value;
		const workspaceId = lock.workspace.value;
		if (acting._tag !== "UserSession" || !isUuid(id) || !isUuid(workspaceId)) {
			return yield* Effect.fail(hidden);
		}
		const [held] = yield* query((db) =>
			db
				.select({ workspace: invitation.workspaceId, role: invitation.role })
				.from(invitation)
				.innerJoin(user, eq(user.id, acting.userId))
				.where(
					and(
						eq(invitation.id, id),
						eq(invitation.workspaceId, workspaceId),
						eq(invitation.status, "pending"),
						gt(invitation.expiresAt, sql`now()`),
						eq(invitation.email, sql`lower(${user.email})`),
						accounts.requireEmailVerification ? eq(user.emailVerified, true) : undefined,
					),
				)
				.limit(1)
				// Held until it is accepted, so sending it again or cancelling it waits.
				.for("update", { of: invitation }),
		);
		if (!held || held.role === "viewer") return yield* Effect.fail(hidden);
		const proof: HoldsInvitation<P, I> = HoldsInvitationProof.prove([principal, invitationId], {
			principal,
			invitation: invitationId,
			userId: acting.userId,
			workspace: held.workspace,
			role: held.role,
		});
		return proof;
	});
