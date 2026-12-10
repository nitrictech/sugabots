import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import { query } from "../database/database.ts";
import type { Principal } from "../principal.ts";
import {
	actorOf,
	decideReach,
	type MemberPlace,
	memberReaches,
	type ProjectFacts,
	type ReachFacts,
	reachFacts,
	whoActs,
} from "./facts.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import type { HoldsWorkspaceLock } from "./workspace-lock.ts";

/**
 * P's member may put themselves in the project J: a public project members
 * made, in a workspace they belong to, or one they are in already. A bot, for
 * its asker, may only in member bounds, as this changes who reaches what. A
 * private project they aren't in, or a bot's default project, which nobody
 * joins, is hidden from them. Proved under J's workspace's lock (see
 * `HoldsWorkspaceLock`), so a project made private meanwhile is hidden.
 */
export interface CanJoinProject<P, J> extends Proof<"CanJoinProject", [P, J]> {
	readonly principal: Named<P, Principal>;
	readonly project: Named<J, string>;
	/** J's workspace, which services take from here. */
	readonly workspace: string;
	readonly facts: ProjectFacts;
	/** The member who joins, with their role and whether they are in J already. */
	readonly member: MemberPlace;
}

const CanJoinProjectProof = defineProof("CanJoinProject");

const hidden = new ResourceHidden({ resource: "project" });

/** The member who would join: a member signed in, or a bot's asker in member bounds. */
function joiner(principal: Principal, facts: ReachFacts): MemberPlace | undefined {
	if (principal._tag === "MemberSession") return facts.member;
	if (
		principal._tag !== "BotForAsker" ||
		principal.bounds.kind !== "member" ||
		principal.workspace !== facts.project.workspace
	)
		return undefined;
	if (!principal.admission) return facts.member;
	const admitted = principal.admission.projects[facts.project.id];
	if (!admitted?.memberReaches && facts.project.visibility === "private") return undefined;
	return {
		actor: actorOf(principal.asker, principal.admission.role ?? undefined),
		inProject: admitted?.inProject ?? false,
	};
}

/** Whether `member` may join the project `facts` describes, or is in it already. */
export function mayJoin(member: MemberPlace, facts: ProjectFacts): boolean {
	if (member.actor.workspaceRole === undefined) return false;
	if (facts.defaultOf !== null) return false;
	return facts.visibility === "public" || memberReaches(member, facts);
}

export const checkProjectJoin = (principal: Principal, projectId: string, workspaceId?: string) =>
	Effect.gen(function* () {
		const facts = yield* query((db) => reachFacts(db, projectId, whoActs(principal)));
		if (!facts || (workspaceId !== undefined && facts.project.workspace !== workspaceId)) {
			return yield* Effect.fail(hidden);
		}
		const member = joiner(principal, facts);
		if (!member) {
			const reaches = decideReach(principal, facts, undefined).kind === "reaches";
			return yield* Effect.fail(
				reaches ? new ActionForbidden({ proof: "CanJoinProject" }) : hidden,
			);
		}
		if (!mayJoin(member, facts.project)) return yield* Effect.fail(hidden);
		return { facts: facts.project, member };
	});

export const proveCanJoinProject = <P, W, J>(
	{ principal, workspace }: HoldsWorkspaceLock<P, W>,
	projectId: Named<J, string>,
) =>
	Effect.gen(function* () {
		const { facts, member } = yield* checkProjectJoin(
			principal.value,
			projectId.value,
			workspace.value,
		);
		const proof: CanJoinProject<P, J> = CanJoinProjectProof.prove([principal, projectId], {
			principal,
			project: projectId,
			workspace: facts.workspace,
			facts,
			member,
		});
		return proof;
	});
