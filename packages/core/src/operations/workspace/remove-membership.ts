import { workspaceContracts } from "@sugabots/contracts/operations/workspace";
import { Effect } from "effect";
import type { Principal } from "../../principal.ts";
import { proveIsMember } from "../../proofs/is-member.ts";
import {
	type CanChangeMembership,
	proveCanChangeMembership,
} from "../../proofs/membership-changes.ts";
import { named } from "../../proofs/proof.ts";
import { type HoldsWorkspaceLock, underWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { memberOfMembership } from "../../workspaces/membership/member-reads.ts";
import { Membership } from "../../workspaces/membership/membership.ts";
import { workspaceIdOf } from "../../workspaces/workspace-reference.ts";
import { defineOperation } from "../operation.ts";

// Even a preview can name Private projects the administrator hasn't joined.
const forRemoval = <A, E, R>(
	principal: Principal,
	input: { workspace: string; membershipId: string },
	body: <P, W, U>(
		membership: Membership.Interface,
		lock: HoldsWorkspaceLock<P, W>,
		canRemove: CanChangeMembership<P, W, U>,
	) => Effect.Effect<A, E, R>,
) =>
	Effect.gen(function* () {
		const membership = yield* Membership.Service;
		const workspaceId = yield* workspaceIdOf(input.workspace);
		return yield* underWorkspaceLock(principal, workspaceId, (lock) =>
			Effect.gen(function* () {
				yield* proveIsMember(lock.principal);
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
