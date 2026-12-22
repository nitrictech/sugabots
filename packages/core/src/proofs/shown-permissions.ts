/**
 * What the API tells a member they may do, so the web app offers only what
 * the operations allow. Each flag is decided by the rule the prover behind
 * its operation checks, for a member signed in, by calling that rule rather
 * than restating it. Nothing here makes a proof.
 */

import type {
	BotPermissions,
	ProjectPermissions,
	ResourcePermissions,
	WorkspacePermissions,
} from "@sugabots/contracts";
import { type Actor, type BotFacts, mayOnBot } from "../authorization/permissions.ts";
import { mayJoin } from "./can-join-project.ts";
import { takesOverDesktop } from "./can-use-computer.ts";
import { memberManagingChats } from "./chat-permissions.ts";
import {
	type MemberPlace,
	managesBot,
	memberReaches,
	memberReachesBot,
	type ProjectAccess,
	type ReachedAs,
	restrictsBot,
} from "./facts.ts";
import {
	deletesWorkspace,
	handsOverOwnership,
	managesMembers,
	mayHandle,
} from "./membership-changes.ts";
import {
	changesIn,
	memberAddingToProject,
	memberChangingMembers,
	memberChangingSettings,
	memberDeleting,
	memberLeaving,
	memberManaging,
	memberManagingBotConnectors,
	memberStartingRuns,
} from "./project-permissions.ts";
import { createsBots, createsProjects, managesWorkspace } from "./workspace-permissions.ts";

/** What `actor` may do in the workspace, by the roles its provers check. */
export function workspacePermissionsShown(actor: Actor): WorkspacePermissions {
	const managesIt = managesWorkspace(actor);
	return {
		createProjects: createsProjects(actor),
		createBots: createsBots(actor, "public"),
		createPersonalBots: createsBots(actor, "personal"),
		updateWorkspace: managesIt,
		manageProviders: managesIt,
		manageMembers: managesMembers(actor),
		chooseSystemModel: managesIt,
		manageUsage: managesIt,
		manageAdmins: managesMembers(actor) && mayHandle(actor, "admin"),
		handOverOwnership: handsOverOwnership(actor),
		deleteWorkspace: deletesWorkspace(actor),
	};
}

/** What the member at `place` may do with the project, which is one members made. */
export function projectPermissionsShown(
	place: MemberPlace,
	project: ProjectAccess,
	soleManager: boolean,
): ProjectPermissions {
	const { decides } = asMember(place, project);
	const manageMembers = decides(memberChangingMembers);
	return {
		rename: decides(memberChangingSettings),
		addMembersAndBots: decides(memberAddingToProject),
		manageBotConnectors: decides(memberManagingBotConnectors),
		manageMembers,
		manageBots: manageMembers,
		leave: !soleManager && decides(memberLeaving),
		join: place.projectRole === null && mayJoin(place, project),
		delete: decides(memberDeleting),
		resources: resourcePermissionsShown(place, project),
	};
}

/** A member controls their work with a bot independently of managing the bot. */
export function botPermissionsShown(
	actor: Actor,
	bot: BotFacts & { readonly id: string },
): BotPermissions {
	const memberFacing = { ...bot, systemBot: false };
	const managesIt = managesBot(actor, bot);
	return {
		update: managesIt,
		delete: managesIt || restrictsBot(actor, memberFacing),
		talk: memberReachesBot(actor, memberFacing),
		manageMembers: mayOnBot(actor, "bot.members.manage", bot),
		resources: resourcePermissionsShown(
			{ actor, projectRole: null },
			{
				personalMemberId: actor.memberId,
				visibility: "private",
				defaultOf: bot,
			},
		),
	};
}

/** What the member can do with the resources in this project. */
function resourcePermissionsShown(place: MemberPlace, project: ProjectAccess): ResourcePermissions {
	const { reaches, decides } = asMember(place, project);
	const manages = decides(memberManaging);
	const restricts =
		project.defaultOf !== null &&
		restrictsBot(place.actor, { ...project.defaultOf, systemBot: false });
	const mayChange = reaches && changesIn({ kind: "member", place }, project);
	return {
		readHistory: reaches,
		editFiles: mayChange,
		resolveChats: mayChange,
		// A bot's settings are for whoever manages or restricts it; a project's for anyone in it.
		openSettings: project.defaultOf
			? managesBot(place.actor, project.defaultOf) || restricts
			: reaches,
		deleteFiles: decides(memberManagingChats),
		manageConnectors: manages,
		manageComputer: manages,
		useDesktop: reaches && takesOverDesktop(place, project),
		manageAutomations: manages,
		// An admin restricting a bot they don't reach may only switch its automations off.
		pauseAutomations: manages || restricts,
		runAutomations: decides(memberStartingRuns),
	};
}

/**
 * The member at `place` as the provers meet them in the project: whether they
 * reach it, which every prover there checks first, and whether a rule that
 * names the member it lets act lets them.
 */
function asMember(place: MemberPlace, project: ProjectAccess) {
	const as: ReachedAs = { kind: "member", place };
	const reaches = memberReaches(place, project);
	return {
		reaches,
		decides: (rule: (as: ReachedAs, project: ProjectAccess) => MemberPlace | undefined) =>
			reaches && rule(as, project) !== undefined,
	};
}
