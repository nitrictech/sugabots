import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import type { Principal } from "../../principal.ts";
import { type CanRemoveMember, proveCanChangeMembership } from "../../proofs/membership-changes.ts";
import { named } from "../../proofs/proof.ts";
import { type HoldsWorkspaceLock, underWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { memberOfMembership } from "../../workspaces/membership/member-reads.ts";
import { Membership } from "../../workspaces/membership/membership.ts";
import { workspaceIdOf } from "../../workspaces/workspace-reference.ts";
import { defineOperation } from "../operation.ts";

// Listing Private projects for handover requires the same authority as removal.
const forRemoval = <A, E, R>(
	principal: Principal,
	input: { workspace: string; membershipId: string },
	body: <P, W, U>(
		membership: Membership.Interface,
		lock: HoldsWorkspaceLock<P, W>,
		canRemove: CanRemoveMember<P, W, U>,
	) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const membership = yield* Membership.Service;
		const workspaceId = yield* workspaceIdOf(input.workspace);
		return yield* underWorkspaceLock(principal, workspaceId, (lock) =>
			Effect.gen(function* () {
				const memberId = yield* memberOfMembership(workspaceId, input.membershipId);
				return yield* named(memberId, (member) =>
					Effect.flatMap(proveCanChangeMembership(lock, member, { kind: "removal" }), (canRemove) =>
						body(membership, lock, canRemove),
					),
				);
			}),
		);
	});

export const requiredReplacements = defineOperation(
	workspaceContracts["workspaces.requiredReplacements"],
	(principal, input) =>
		forRemoval(principal, input, (membership, _lock, canRemove) =>
			membership.requiredReplacements(canRemove),
		),
);

export const removeWithReplacements = defineOperation(
	workspaceContracts["workspaces.removeWithReplacements"],
	(principal, input) =>
		forRemoval(principal, input, (membership, lock, canRemove) =>
			membership.removeWithReplacements(lock, canRemove, input.replacements),
		),
);

export const removeMembership = defineOperation(
	workspaceContracts["workspaces.removeMembership"],
	(principal, input) =>
		forRemoval(principal, input, (membership, lock, canRemove) =>
			membership.beginRemoval(lock, canRemove),
		),
);
