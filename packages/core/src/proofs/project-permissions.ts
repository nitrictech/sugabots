import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import type { ProjectPermission } from "../authorization/permissions.ts";
import { query } from "../database/database.ts";
import { project as projects } from "../database/schema.ts";
import {
	type MemberPlace,
	managesProject,
	mayInProjectAs,
	memberActing,
	type ProjectAccess,
	projectForWorkspaceSettings,
	type ReachedAs,
} from "./facts.ts";
import { defineProof, type Named, type Proof } from "./proof.ts";
import type { ReachesChat } from "./reaches-chat.ts";
import type { ReachesProject } from "./reaches-project.ts";
import type { HoldsWorkspaceLock } from "./workspace-lock.ts";
import type { CanManageWorkspace } from "./workspace-permissions.ts";

/**
 * What P may do in a project or a chat it reaches. Each is a pure function of
 * the reach proof, by the project grant table for the member acting (a member
 * signed in, or a bot's asker within its bounds). A run may do what its bot
 * reaches but manages nothing and changes no one's place; a webhook call and
 * system work hold no permission where they reach.
 */

/** P may post and react in the chat C. A viewer takes part; a viewer's bot changes nothing. */
export interface CanTakePart<P, C> extends Proof<"CanTakePart", [P, C]> {
	readonly reach: ReachesChat<P, C>;
}

/** P may change what is in chat C, such as writing a file there. */
export interface CanChangeChat<P, C> extends Proof<"CanChangeChat", [P, C]> {
	readonly reach: ReachesChat<P, C>;
}

/**
 * P manages resources in J as a project Manager, the member in their
 * personal project or a bot manager in a legacy project.
 */
export interface CanManageProject<P, J> extends Proof<"CanManageProject", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	/** The member whose permissions gave it: a member signed in, or a bot's asker. */
	readonly member: MemberPlace;
}

/** P can edit automations in J without managing its other resources. */
export interface CanManageAutomations<P, J, Via extends "settings" | "chat" = "settings">
	extends Proof<"CanManageAutomations", [P, J]> {
	readonly via: Via;
	readonly reach: ReachesProject<P, J>;
	readonly member: MemberPlace;
}

/**
 * P may change which hosts the project J's computer may reach beyond the
 * workspace's: whoever manages J. A bot may only in member bounds, where each
 * change asks its member: a bot in a chat asks for a host instead, which J's
 * managers decide.
 */
export interface CanChangeAllowedHosts<P, J> extends Proof<"CanChangeAllowedHosts", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	/** The member whose permissions gave it, whom a host they add records. */
	readonly member: MemberPlace;
}

/**
 * P may see the project J's connectors and their settings: a member or asker
 * whose role reads them there, which is anyone who reaches J, or a run, which
 * may read what its bot reaches. A webhook call and system work read none.
 */
export interface CanReadConnectors<P, J> extends Proof<"CanReadConnectors", [P, J]> {
	readonly reach: ReachesProject<P, J>;
}

/**
 * Only a Manager can change project J's settings. A bot's default project
 * has no settings of its own. A bot can act only within its member's bounds.
 * Check reach and settings under the workspace lock because changing the
 * visibility or default bot can change who has access.
 */
export interface CanChangeProjectSettings<P, J> extends Proof<"CanChangeProjectSettings", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	/** The member whose permissions gave it: a member signed in, or a bot's asker. */
	readonly member: MemberPlace;
}

/** A Manager, or a Contributor in a Public project, can add Contributors and bots. */
export interface CanAddToProject<P, J> extends Proof<"CanAddToProject", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	readonly member: MemberPlace;
}

/** Workspace Settings may change project membership without reaching the project or changing its bots. */
export interface CanAdministerProjectMembers<P, J>
	extends Proof<"CanAdministerProjectMembers", [P, J]> {
	readonly workspace: string;
	readonly project: Named<J, string>;
	readonly actorId: string;
}

/** Only a Manager can change roles or remove other project members and bots. */
export interface CanChangeProjectMembers<P, J> extends Proof<"CanChangeProjectMembers", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	/** The member whose permissions gave it: a member signed in, or a bot's asker. */
	readonly member: MemberPlace;
}

/** A signed-in Manager may delete project J or one of its chats under the workspace lock. */
export interface CanDeleteProject<P, J> extends Proof<"CanDeleteProject", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	readonly member: MemberPlace;
}

/**
 * P's member may leave the project. The store checks under the workspace lock
 * that another Manager will remain.
 */
export interface CanLeaveProject<P, J> extends Proof<"CanLeaveProject", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	/** The member who leaves, whom the write takes from here. */
	readonly member: MemberPlace;
}

/**
 * P's member may start a manual run of the project J's automations: anyone
 * reaching it but a viewer, by `automation.run`. A bot may for its asker,
 * within its bounds; a run, a webhook call and system work may not, as a
 * manual run is somebody's.
 */
export interface CanRunAutomations<P, J> extends Proof<"CanRunAutomations", [P, J]> {
	readonly reach: ReachesProject<P, J>;
	/** The member the run is started for, whom it records: a member signed in, or a bot's asker. */
	readonly member: MemberPlace;
}

export interface CanReadProjectRuns<P, J> extends Proof<"CanReadProjectRuns", [P, J]> {
	readonly reach: ReachesProject<P, J>;
}

const CanReadProjectRunsProof = defineProof("CanReadProjectRuns");

export const proveCanReadProjectRuns = <P, J>(
	reach: ReachesProject<P, J>,
): Effect.Effect<CanReadProjectRuns<P, J>, ResourceHidden> => {
	const { kind } = reach.as;
	if (kind !== "member" && kind !== "asker" && kind !== "run") {
		return Effect.fail(new ResourceHidden({ resource: "project" }));
	}
	return Effect.succeed(CanReadProjectRunsProof.prove([reach.principal, reach.project], { reach }));
};

const CanTakePartProof = defineProof("CanTakePart");
const CanChangeChatProof = defineProof("CanChangeChat");
const CanManageProjectProof = defineProof("CanManageProject");
const CanManageAutomationsProof = defineProof("CanManageAutomations");
const CanChangeAllowedHostsProof = defineProof("CanChangeAllowedHosts");

const CanReadConnectorsProof = defineProof("CanReadConnectors");
const CanChangeProjectSettingsProof = defineProof("CanChangeProjectSettings");
const CanAddToProjectProof = defineProof("CanAddToProject");
const CanAdministerProjectMembersProof = defineProof("CanAdministerProjectMembers");
const CanChangeProjectMembersProof = defineProof("CanChangeProjectMembers");
const CanDeleteProjectProof = defineProof("CanDeleteProject");
const CanLeaveProjectProof = defineProof("CanLeaveProject");
const CanRunAutomationsProof = defineProof("CanRunAutomations");

/**
 * The member whose permissions decide a change to who reaches the project: a
 * member signed in, or a bot's asker in member bounds. None for anyone else.
 */
function memberChangingReach(as: ReachedAs): MemberPlace | undefined {
	if (as.kind === "member") return as.place;
	if (as.kind === "asker" && as.bounds.kind === "member") return as.place;
	return undefined;
}

/**
 * A member or asker with `project.change`, or a run. See `CanChangeChat`.
 */
export function changesIn(as: ReachedAs, project: ProjectAccess): boolean {
	if (as.kind === "run") return true;
	return (
		(as.kind === "member" || as.kind === "asker") &&
		mayInProjectAs(as.place, project, "project.change")
	);
}

/** The member whose permissions let `as` manage the project, if they do. `CanManageProject`. */
export function memberManaging(as: ReachedAs, project: ProjectAccess): MemberPlace | undefined {
	const member = memberActing(as);
	return member && managesProject(member, project) ? member : undefined;
}

export function memberManagingAutomations(as: ReachedAs, project: ProjectAccess) {
	if (project.defaultOf) return memberManaging(as, project);
	const member = memberActing(as);
	return member && mayInProjectAs(member, project, "automation.manage") ? member : undefined;
}

/** Project managers choose the bots that may use local sign-ins. */
export function memberManagingBotConnectors(
	as: ReachedAs,
	project: ProjectAccess,
): MemberPlace | undefined {
	return memberManaging(as, project);
}

/**
 * The member whose permissions let `as` change the project's settings, if
 * they do. `CanChangeProjectSettings`.
 */
export function memberChangingSettings(
	as: ReachedAs,
	project: ProjectAccess,
): MemberPlace | undefined {
	return memberChangingReachWith(as, project, "project.update");
}

/** Public projects let Contributors add members and bots without granting role changes. */
export function memberAddingToProject(
	as: ReachedAs,
	project: ProjectAccess,
): MemberPlace | undefined {
	return project.visibility === "public"
		? memberChangingReachWith(as, project, "project.add")
		: memberChangingMembers(as, project);
}

/** The member who may remove members or bots and change roles. */
export function memberChangingMembers(
	as: ReachedAs,
	project: ProjectAccess,
): MemberPlace | undefined {
	return memberChangingReachWith(as, project, "project.members.manage");
}

/** Only a signed-in Manager can delete shared history. */
export function memberDeleting(as: ReachedAs, project: ProjectAccess): MemberPlace | undefined {
	return as.kind === "member" && mayInProjectAs(as.place, project, "project.delete")
		? as.place
		: undefined;
}

/** The member `as` would take out of the project, if they may leave it. `CanLeaveProject`. */
export function memberLeaving(as: ReachedAs, project: ProjectAccess): MemberPlace | undefined {
	return memberChangingReachWith(as, project, "project.leave");
}

/**
 * The member a manual run of the project's automations would be started for,
 * if `as` may start one. `CanRunAutomations`.
 */
export function memberStartingRuns(as: ReachedAs, project: ProjectAccess): MemberPlace | undefined {
	const member = memberActing(as);
	return member && mayInProjectAs(member, project, "automation.run") ? member : undefined;
}

/** The member changing who reaches the project, when the grant tables give them `permission` there. */
function memberChangingReachWith(
	as: ReachedAs,
	project: ProjectAccess,
	permission: ProjectPermission,
): MemberPlace | undefined {
	const member = memberChangingReach(as);
	return member && mayInProjectAs(member, project, permission) ? member : undefined;
}

export const proveCanTakePart = <P, C>(
	reach: ReachesChat<P, C>,
): Effect.Effect<CanTakePart<P, C>, ActionForbidden> => {
	const { as } = reach;
	const takesPart =
		!reach.project.defaultOf?.deleted && (as.kind === "member" || changesIn(as, reach.project));
	if (!takesPart) return Effect.fail(new ActionForbidden({ proof: "CanTakePart" }));
	const proof: CanTakePart<P, C> = CanTakePartProof.prove([reach.principal, reach.chat], { reach });
	return Effect.succeed(proof);
};

export const proveCanChangeChat = <P, C>(
	reach: ReachesChat<P, C>,
): Effect.Effect<CanChangeChat<P, C>, ActionForbidden> => {
	if (!changesIn(reach.as, reach.project)) {
		return Effect.fail(new ActionForbidden({ proof: "CanChangeChat" }));
	}
	const proof: CanChangeChat<P, C> = CanChangeChatProof.prove([reach.principal, reach.chat], {
		reach,
	});
	return Effect.succeed(proof);
};

export const proveCanManageProject = <P, J>(
	reach: ReachesProject<P, J>,
): Effect.Effect<CanManageProject<P, J>, ActionForbidden> => {
	const member = memberManaging(reach.as, reach.facts);
	if (!member) {
		return Effect.fail(new ActionForbidden({ proof: "CanManageProject" }));
	}
	const proof: CanManageProject<P, J> = CanManageProjectProof.prove(
		[reach.principal, reach.project],
		{ reach, member },
	);
	return Effect.succeed(proof);
};

/** Interrupting another session is for a signed-in Manager or the member in their private chats.
 * Managing a bot in its legacy shared project is not enough.
 */
export const proveCanInterruptComputer = <P, J>(reach: ReachesProject<P, J>) =>
	reach.as.kind === "member" && (!reach.facts.defaultOf || reach.facts.personalMemberId !== null)
		? proveCanManageProject(reach)
		: Effect.fail(new ActionForbidden({ proof: "CanInterruptComputer" }));

/** A Contributor's bot can only propose the changes that require approval in chat. */
export const proveCanManageAutomations = <P, J, Via extends "settings" | "chat">(
	reach: ReachesProject<P, J>,
	via: Via,
): Effect.Effect<CanManageAutomations<P, J, Via>, ActionForbidden> => {
	const member =
		reach.as.kind === "asker" && via === "settings"
			? memberManaging(reach.as, reach.facts)
			: memberManagingAutomations(reach.as, reach.facts);
	if (!member) return Effect.fail(new ActionForbidden({ proof: "CanManageAutomations" }));
	return Effect.succeed(
		CanManageAutomationsProof.prove([reach.principal, reach.project], { reach, member, via }),
	);
};

export const proveCanChangeAllowedHosts = <P, J>(
	reach: ReachesProject<P, J>,
): Effect.Effect<CanChangeAllowedHosts<P, J>, ActionForbidden> => {
	// Allowed hosts change only where a change to who reaches what may: in member bounds.
	const member = memberChangingReach(reach.as);
	if (!member || !managesProject(member, reach.facts)) {
		return Effect.fail(new ActionForbidden({ proof: "CanChangeAllowedHosts" }));
	}
	const proof: CanChangeAllowedHosts<P, J> = CanChangeAllowedHostsProof.prove(
		[reach.principal, reach.project],
		{ reach, member },
	);
	return Effect.succeed(proof);
};

export const proveCanReadConnectors = <P, J>(
	reach: ReachesProject<P, J>,
): Effect.Effect<CanReadConnectors<P, J>, ActionForbidden> => {
	const { as } = reach;
	const member = memberActing(as);
	const reads =
		as.kind === "run" ||
		(member !== undefined && mayInProjectAs(member, reach.facts, "connector.read"));
	if (!reads) return Effect.fail(new ActionForbidden({ proof: "CanReadConnectors" }));
	const proof: CanReadConnectors<P, J> = CanReadConnectorsProof.prove(
		[reach.principal, reach.project],
		{ reach },
	);
	return Effect.succeed(proof);
};

export const proveCanChangeProjectSettings = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	reach: ReachesProject<P, J>,
): Effect.Effect<CanChangeProjectSettings<P, J>, ActionForbidden | ResourceHidden> => {
	if (reach.workspace !== lock.workspace.value) {
		return Effect.fail(new ResourceHidden({ resource: "project" }));
	}
	const member = memberChangingSettings(reach.as, reach.facts);
	if (!member) {
		return Effect.fail(new ActionForbidden({ proof: "CanChangeProjectSettings" }));
	}
	const proof: CanChangeProjectSettings<P, J> = CanChangeProjectSettingsProof.prove(
		[reach.principal, reach.project],
		{ reach, member },
	);
	return Effect.succeed(proof);
};

export const checkProjectAddition = <P, J>(reach: ReachesProject<P, J>) => {
	const member = memberAddingToProject(reach.as, reach.facts);
	return member
		? Effect.succeed(member)
		: Effect.fail(new ActionForbidden({ proof: "CanAddToProject" }));
};

export const proveCanAddToProject = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	reach: ReachesProject<P, J>,
): Effect.Effect<CanAddToProject<P, J>, ActionForbidden | ResourceHidden> =>
	Effect.gen(function* () {
		if (reach.workspace !== lock.workspace.value) {
			return yield* new ResourceHidden({ resource: "project" });
		}
		const member = yield* checkProjectAddition(reach);
		return CanAddToProjectProof.prove([reach.principal, reach.project], { reach, member });
	});

export const proveCanAdministerProjectMembers = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	admin: CanManageWorkspace<P, W>,
	project: Named<J, string>,
) =>
	Effect.gen(function* () {
		const workspace = lock.workspace.value;
		const [found] = yield* query((db) =>
			db
				.select({ id: projects.id })
				.from(projects)
				.where(and(eq(projects.id, project.value), projectForWorkspaceSettings(workspace))),
		);
		if (!found) return yield* new ResourceHidden({ resource: "project" });
		const proof: CanAdministerProjectMembers<P, J> = CanAdministerProjectMembersProof.prove(
			[lock.principal, project],
			{
				workspace,
				project,
				actorId: admin.actor.memberId,
			},
		);
		return proof;
	});

export const proveCanChangeProjectMembers = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	reach: ReachesProject<P, J>,
): Effect.Effect<CanChangeProjectMembers<P, J>, ActionForbidden | ResourceHidden> =>
	Effect.gen(function* () {
		if (reach.workspace !== lock.workspace.value) {
			return yield* new ResourceHidden({ resource: "project" });
		}
		const member = memberChangingMembers(reach.as, reach.facts);
		if (!member) return yield* new ActionForbidden({ proof: "CanChangeProjectMembers" });
		const proof: CanChangeProjectMembers<P, J> = CanChangeProjectMembersProof.prove(
			[reach.principal, reach.project],
			{ reach, member },
		);
		return proof;
	});

export const proveCanDeleteProject = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	reach: ReachesProject<P, J>,
): Effect.Effect<CanDeleteProject<P, J>, ActionForbidden | ResourceHidden> => {
	if (reach.workspace !== lock.workspace.value) {
		return Effect.fail(new ResourceHidden({ resource: "project" }));
	}
	const member = memberDeleting(reach.as, reach.facts);
	if (!member) {
		return Effect.fail(new ActionForbidden({ proof: "CanDeleteProject" }));
	}
	const proof: CanDeleteProject<P, J> = CanDeleteProjectProof.prove(
		[reach.principal, reach.project],
		{ reach, member },
	);
	return Effect.succeed(proof);
};

export const proveCanLeaveProject = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	reach: ReachesProject<P, J>,
): Effect.Effect<CanLeaveProject<P, J>, ActionForbidden | ResourceHidden> => {
	if (reach.workspace !== lock.workspace.value) {
		return Effect.fail(new ResourceHidden({ resource: "project" }));
	}
	const member = memberLeaving(reach.as, reach.facts);
	if (!member) {
		return Effect.fail(new ActionForbidden({ proof: "CanLeaveProject" }));
	}
	const proof: CanLeaveProject<P, J> = CanLeaveProjectProof.prove(
		[reach.principal, reach.project],
		{ reach, member },
	);
	return Effect.succeed(proof);
};

export const proveCanRunAutomations = <P, J>(
	reach: ReachesProject<P, J>,
): Effect.Effect<CanRunAutomations<P, J>, ActionForbidden> => {
	const member = memberStartingRuns(reach.as, reach.facts);
	if (!member) {
		return Effect.fail(new ActionForbidden({ proof: "CanRunAutomations" }));
	}
	const proof: CanRunAutomations<P, J> = CanRunAutomationsProof.prove(
		[reach.principal, reach.project],
		{ reach, member },
	);
	return Effect.succeed(proof);
};
