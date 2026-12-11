import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import { type Actor, managesEveryBot } from "../authorization/permissions.ts";
import type { SkillRow } from "../database/schema.ts";
import type { CanManageBot } from "./can-manage-bot.ts";
import type { InWorkspace } from "./in-workspace.ts";
import { defineProof, type Named, named, type Proof } from "./proof.ts";
import { botMayHoldSkill, proveReachesSkill, type ReachesSkill } from "./reaches-skill.ts";
import type { HoldsWorkspaceLock } from "./workspace-lock.ts";

export interface CanCreateSkill<P, W> extends Proof<"CanCreateSkill", [P, W]> {
	readonly inWorkspace: InWorkspace<P, W>;
	readonly actor: Actor;
}

export interface CanEditSkill<P, S> extends Proof<"CanEditSkill", [P, S]> {
	readonly reach: ReachesSkill<P, S>;
	readonly actor: Actor;
}

export interface CanAttachSkill<P, B, S> extends Proof<"CanAttachSkill", [P, B, S]> {
	readonly manage: CanManageBot<P, B>;
	readonly reach: ReachesSkill<P, S>;
}

const CanCreateSkillProof = defineProof("CanCreateSkill");
const CanEditSkillProof = defineProof("CanEditSkill");
const CanAttachSkillProof = defineProof("CanAttachSkill");

const canWrite = (actor: Actor | undefined): actor is Actor =>
	actor !== undefined && !!actor.workspaceRole && actor.workspaceRole !== "viewer";

export const mayEditSkill = (
	actor: Actor | undefined,
	skill: Pick<SkillRow, "createdById" | "visibility">,
) =>
	canWrite(actor) &&
	(skill.createdById === actor.memberId ||
		(skill.visibility === "public" && managesEveryBot(actor)));

export const proveCanCreateSkill = <P, W>(inWorkspace: InWorkspace<P, W>) => {
	const actor = inWorkspace.permissionsOf;
	if (inWorkspace.principal.value._tag !== "MemberSession" || !canWrite(actor)) {
		return Effect.fail(new ActionForbidden({ proof: "CanCreateSkill" }));
	}
	const proof: CanCreateSkill<P, W> = CanCreateSkillProof.prove(
		[inWorkspace.principal, inWorkspace.workspace],
		{ inWorkspace, actor },
	);
	return Effect.succeed(proof);
};

export const proveCanEditSkill = <P, S>(reach: ReachesSkill<P, S>) => {
	const actor = reach.viewer;
	if (!actor || !mayEditSkill(actor, reach.facts)) {
		return Effect.fail(new ActionForbidden({ proof: "CanEditSkill" }));
	}
	const proof: CanEditSkill<P, S> = CanEditSkillProof.prove([reach.principal, reach.skill], {
		reach,
		actor,
	});
	return Effect.succeed(proof);
};

export const proveCanAttachSkill = <P, W, B, S>(
	lock: HoldsWorkspaceLock<P, W>,
	manage: CanManageBot<P, B>,
	reach: ReachesSkill<P, S>,
) => {
	if (
		reach.facts.workspaceId !== lock.workspace.value ||
		manage.workspace !== lock.workspace.value
	) {
		return Effect.fail(new ResourceHidden({ resource: "skill" }));
	}
	if (
		reach.principal.value._tag !== "MemberSession" ||
		!botMayHoldSkill(manage.facts, reach.facts)
	) {
		return Effect.fail(new ActionForbidden({ proof: "CanAttachSkill" }));
	}
	const proof: CanAttachSkill<P, B, S> = CanAttachSkillProof.prove(
		[reach.principal, manage.bot, reach.skill],
		{ manage, reach },
	);
	return Effect.succeed(proof);
};

export interface CanDeleteSkills<P, W, Selection>
	extends Proof<"CanDeleteSkills", [P, W, Selection]> {
	readonly lock: HoldsWorkspaceLock<P, W>;
	readonly selection: Named<Selection, readonly string[]>;
}

const CanDeleteSkillsProof = defineProof("CanDeleteSkills");

export const proveCanDeleteSkills = <P, W, Selection>(
	lock: HoldsWorkspaceLock<P, W>,
	selection: Named<Selection, readonly string[]>,
) =>
	Effect.gen(function* () {
		yield* Effect.forEach(
			selection.value,
			(id) =>
				named(id, (skill) =>
					Effect.gen(function* () {
						const reach = yield* proveReachesSkill(lock.principal, skill);
						if (reach.facts.workspaceId !== lock.workspace.value)
							return yield* new ResourceHidden({ resource: "skill" });
						yield* proveCanEditSkill(reach);
					}),
				),
			{ discard: true },
		);
		const proof: CanDeleteSkills<P, W, Selection> = CanDeleteSkillsProof.prove(
			[lock.principal, lock.workspace, selection],
			{ lock, selection },
		);
		return proof;
	});
