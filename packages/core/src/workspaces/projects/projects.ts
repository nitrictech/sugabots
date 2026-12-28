export * as Projects from "./projects.ts";

import type {
	Bot,
	MemberParticipant,
	Project,
	ProjectMember,
	ProjectRole,
	ProjectUpdate,
} from "@sugabots/contracts";
import type { ComputerMadeMeanwhile } from "@sugabots/contracts/errors/computers";
import {
	type BotNotPublic,
	EmptyProjectUpdate,
	type LastProjectManager,
	type LeadsProjects,
	type NotInProject,
	NotInWorkspace,
	type PersonalBotInProject,
	type ProjectGone,
	type ProjectHasPrivateBots,
	type ProjectManagerIneligible,
	type ProjectSlugTaken,
	type UnusableProjectName,
} from "@sugabots/contracts/errors/projects";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { Context, Effect, Layer } from "effect";
import type { Actor } from "../../authorization/permissions.ts";
import { type FenceRefusal, holdTurnOf, recordTurnProjectGrant } from "../../chats/turns/turns.ts";
import { ProjectComputers } from "../../computers/project-computers.ts";
import { serviceOperations, Transaction, transaction } from "../../database/database.ts";
import { EventOutbox } from "../../database/events/outbox.ts";
import { Email } from "../../email/email.ts";
import type { Approved } from "../../proofs/approved.ts";
import type { CanJoinProject } from "../../proofs/can-join-project.ts";
import type { ProjectDeletionStarted } from "../../proofs/deletion-started.ts";
import { memberActing, workspaceActor } from "../../proofs/facts.ts";
import type {
	CanAddToProject,
	CanAdministerProjectMembers,
	CanChangeProjectMembers,
	CanChangeProjectSettings,
	CanDeleteProject,
	CanLeaveProject,
} from "../../proofs/project-permissions.ts";
import type { Named } from "../../proofs/proof.ts";
import type { ReachesBot } from "../../proofs/reaches-bot.ts";
import type { ReachesProject } from "../../proofs/reaches-project.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";
import type { CanCreateProjects, CanReadWorkspace } from "../../proofs/workspace-permissions.ts";
import { ServerSettings } from "../../server-settings/server-settings.ts";
import { pinsChanged } from "../../streams/pins-changed.ts";
import { reachChanged, reachNarrowed } from "../../streams/reach-changes.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { projectBots } from "../bots/bot-reads.ts";
import { lockMemberPins } from "../pins.ts";
import {
	approvalsChanged,
	listingFor,
	requestAddition,
	type Target,
	takeAccessRequest,
} from "./access-requests.ts";
import { newProjectSlug, projectSeenAs } from "./project.ts";
import {
	membersReachingProjectNamed,
	projectAfterChange,
	projectMembers,
	projectsListedTo,
} from "./project-reads.ts";
import { ProjectStore } from "./project-store.ts";

/**
 * A workspace's projects, who is in them, and their bots, for operations that
 * have proved what each call needs. Each method takes the workspace and the
 * project from its proofs, and returns projects as the member acting sees
 * them, permissions and all: a member signed in, or a bot's asker.
 *
 * Making or deleting a project, and changing who is in it, member or bot,
 * including its default bot, are proved under its workspace's lock (see
 * `HoldsWorkspaceLock`), demand the transaction that holds it, and record a
 * `reach.changed` event there. Those a bot may do for its asker demand the
 * call's `Approved` proof, and hold its turn's fence in that transaction.
 */
export interface Interface {
	/** The projects of the workspace its reader is in, and the public ones they could join, by name. */
	readonly list: <P, W>(canRead: CanReadWorkspace<P, W>) => Effect.Effect<Project[]>;
	/** Changes only the signed-in member's shortcut for a project they belong to. */
	readonly setPinned: <P, J>(
		member: SignedInUser<P>,
		reach: ReachesProject<P, J>,
		pinned: boolean,
	) => Effect.Effect<void, ResourceHidden>;
	/** Creates the approved project with its optional first bot. */
	readonly create: <P, W, X>(
		lock: HoldsWorkspaceLock<P, W>,
		canCreate: CanCreateProjects<P, W>,
		approved: Approved<P, X, [W], "projects.create">,
	) => Effect.Effect<
		Project,
		UnusableProjectName | ProjectSlugTaken | BotNotPublic | PersonalBotInProject | FenceRefusal,
		Transaction
	>;
	/** A Manager chooses a default from the project's bots under the workspace lock. */
	readonly update: <P, J>(
		canChange: CanChangeProjectSettings<P, J>,
		changes: ProjectUpdate,
	) => Effect.Effect<
		Project,
		EmptyProjectUpdate | ProjectGone | ProjectSlugTaken | ResourceHidden | ProjectHasPrivateBots,
		Transaction
	>;
	readonly beginRemoval: <P, J>(
		canDelete: CanDeleteProject<P, J>,
	) => Effect.Effect<ProjectComputers.Project, never, Transaction>;
	readonly remove: <W, J>(
		started: ProjectDeletionStarted<W, J, "project">,
	) => Effect.Effect<void, ComputerMadeMeanwhile, Transaction>;
	/** The members in the project, by name. */
	readonly members: <P, J>(reach: ReachesProject<P, J>) => Effect.Effect<ProjectMember[]>;
	/**
	 * The members who reach the project, by name, as a mention in its chats can
	 * name them: in a project members made, its members; in a bot's default
	 * project, which has none, whoever reaches the bot.
	 */
	readonly membersReaching: <P, J>(
		reach: ReachesProject<P, J>,
	) => Effect.Effect<MemberParticipant[]>;
	readonly requestAccess: <P, W, J>(
		lock: HoldsWorkspaceLock<P, W>,
		sender: SignedInUser<P>,
		reach: ReachesProject<P, J>,
		target: Target,
	) => Effect.Effect<void, ResourceHidden, Transaction>;
	readonly decideAccessRequest: <P, J>(
		manager: SignedInUser<P>,
		canManage: CanChangeProjectMembers<P, J>,
		requestId: string,
		decision: "approve" | "deny",
	) => Effect.Effect<
		void,
		ResourceHidden | NotInWorkspace | BotNotPublic | PersonalBotInProject,
		Transaction
	>;
	/** Prepare only the listing link under the lock. Send after releasing it. */
	readonly listingEmail: <P, W, J>(
		lock: HoldsWorkspaceLock<P, W>,
		sender: SignedInUser<P>,
		reach: ReachesProject<P, J>,
		memberId: string,
	) => Effect.Effect<Email.Message, ResourceHidden, Transaction>;
	/** Adds `member` to the project. Adding somebody already in it changes nothing. */
	readonly addMember: <P, J, U>(
		canChange: CanAddToProject<P, J> | CanAdministerProjectMembers<P, J>,
		member: Named<U, string>,
	) => Effect.Effect<void, NotInWorkspace, Transaction>;
	readonly changeRole: <P, J, U>(
		canChange: CanChangeProjectMembers<P, J> | CanAdministerProjectMembers<P, J>,
		member: Named<U, string>,
		role: ProjectRole,
	) => Effect.Effect<
		void,
		LastProjectManager | ProjectManagerIneligible | NotInProject,
		Transaction
	>;
	/** Takes a member out if the project will still have a Manager. */
	readonly removeMember: <P, J, U>(
		canChange: CanChangeProjectMembers<P, J> | CanAdministerProjectMembers<P, J>,
		member: Named<U, string>,
	) => Effect.Effect<void, LastProjectManager | NotInProject, Transaction>;
	/** Takes the member leaving out of the project, on the same terms as {@link Interface.removeMember}. */
	readonly leave: <P, J>(
		canLeave: CanLeaveProject<P, J>,
	) => Effect.Effect<void, LastProjectManager | NotInProject, Transaction>;
	/**
	 * Puts the member joining in the project. Joining one they are in changes
	 * nothing. Checked again as they join, so a project made private
	 * meanwhile is hidden from them.
	 */
	readonly join: <P, W, J, X>(
		lock: HoldsWorkspaceLock<P, W>,
		canJoin: CanJoinProject<P, J>,
		approved: Approved<P, X, [J], "projects.join">,
	) => Effect.Effect<Project, ResourceHidden | FenceRefusal, Transaction>;
	/** The project's bots, by name, as the member acting sees them. */
	readonly bots: <P, J>(reach: ReachesProject<P, J>) => Effect.Effect<Bot[]>;
	/** Adds a Shared bot once. */
	readonly addBot: <P, W, J, B, X>(
		lock: HoldsWorkspaceLock<P, W>,
		canChange: CanAddToProject<P, J>,
		bot: ReachesBot<P, B>,
		approved: Approved<P, X, [J, B], "projects.addBot">,
	) => Effect.Effect<void, BotNotPublic | PersonalBotInProject | FenceRefusal, Transaction>;
	/** A Manager must choose a replacement first if other bots remain. */
	readonly removeBot: <P, J, B>(
		canChange: CanChangeProjectMembers<P, J>,
		bot: Named<B, string>,
	) => Effect.Effect<void, LeadsProjects, Transaction>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Projects") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Projects");
	const store = yield* ProjectStore.Service;
	const outbox = yield* EventOutbox.Service;
	const from = yield* Email.transactionalSender;
	const { webAppUrl } = yield* ServerSettings.Service;

	/** Records, in the transaction that changed them, that the project's members or bots changed. */
	const membersChanged = ({ workspaceId, projectId }: { workspaceId: string; projectId: string }) =>
		outbox.publish([reachChanged(workspaceId, { kind: "project", projectId })]);

	const memberChange = <P, J>(
		proof:
			| CanAddToProject<P, J>
			| CanChangeProjectMembers<P, J>
			| CanLeaveProject<P, J>
			| CanAdministerProjectMembers<P, J>,
		memberId: string,
	) => {
		const target = "reach" in proof ? proof.reach : proof;
		return {
			workspaceId: target.workspace,
			projectId: target.project.value,
			actorId: "member" in proof ? proof.member.actor.memberId : proof.actorId,
			memberId,
		};
	};

	const removeProjectMember = <P, J>(
		proof:
			| CanChangeProjectMembers<P, J>
			| CanLeaveProject<P, J>
			| CanAdministerProjectMembers<P, J>,
		memberId: string,
	) =>
		Effect.gen(function* () {
			const change = memberChange(proof, memberId);
			yield* store.removeMember(change);
			yield* outbox.publish([reachNarrowed(change.workspaceId)]);
		});

	return Service.of({
		list: (canRead) =>
			operation(
				"list",
				projectsListedTo(canRead.inWorkspace.workspace.value, canRead.actor.memberId),
			),

		setPinned: (member, reach, pinned) =>
			operation(
				"setPinned",
				transaction(
					Effect.gen(function* () {
						const pins = yield* lockMemberPins(reach.workspace, member.userId);
						yield* pins.setProject(reach.project.value, pinned);
						yield* outbox.publish([pinsChanged(member.userId, reach.workspace, "project")]);
					}),
				),
			),

		create: (lock, canCreate, approved) =>
			operation(
				"create",
				Effect.gen(function* () {
					yield* Transaction;
					yield* holdTurnOf(lock.principal.value, "update");
					const { workspace: _workspace, ...input } = approved.input;
					const workspaceId = lock.workspace.value;
					const slug = yield* newProjectSlug(input);
					const row = yield* store.create(workspaceId, {
						...input,
						slug,
						creatorId: canCreate.actor.memberId,
					});
					yield* recordTurnProjectGrant(lock.principal.value, row.id);
					yield* outbox.publish([
						reachChanged(workspaceId, { kind: "project", projectId: row.id }),
					]);
					return projectSeenAs(
						row,
						{
							actor: canCreate.actor,
							projectRole: "manager",
						},
						true,
					);
				}),
			),

		update: (canChange, changes) =>
			operation(
				"update",
				Effect.gen(function* () {
					const { reach, member } = canChange;
					if (Object.values(changes).every((value) => value === undefined)) {
						return yield* new EmptyProjectUpdate();
					}
					yield* Transaction;
					const updated = yield* store.update(reach.workspace, reach.project.value, changes);
					// Members who can no longer find the project must hear about a visibility change too.
					if (changes.visibility !== undefined) {
						yield* outbox.publish([reachNarrowed(reach.workspace)]);
					} else if (changes.leadBotId !== undefined) {
						yield* membersChanged({ workspaceId: reach.workspace, projectId: reach.project.value });
					}
					return yield* projectAfterChange(updated, member);
				}),
			),

		beginRemoval: ({ reach, member }) =>
			operation(
				"beginRemoval",
				Effect.gen(function* () {
					yield* Transaction;
					const removed = { workspaceId: reach.workspace, projectId: reach.project.value };
					if (yield* store.markDeleting(removed.workspaceId, removed.projectId)) {
						yield* ProjectStore.removeProjectBots({ ...removed, actorId: member.actor.memberId });
						yield* membersChanged(removed);
					}
					return removed;
				}),
			),

		remove: ({ workspace, project }) =>
			operation(
				"remove",
				Effect.gen(function* () {
					const workspaceId = workspace.value;
					const projectId = project.value;
					yield* Transaction;
					yield* ProjectComputers.lockWithoutComputer({ workspaceId, projectId });
					yield* store.remove(workspaceId, projectId);
					yield* outbox.publish([reachNarrowed(workspaceId)]);
				}),
			),

		members: (reach) => operation("members", projectMembers(reach.project.value)),

		membersReaching: (reach) =>
			operation("membersReaching", membersReachingProjectNamed(reach.project.value)),

		requestAccess: (lock, sender, reach, target) =>
			operation(
				"requestAccess",
				requestAddition(lock, sender, reach, target).pipe(Effect.flatMap(outbox.publish)),
			),

		decideAccessRequest: (manager, canManage, requestId, decision) =>
			operation(
				"decideAccessRequest",
				Effect.gen(function* () {
					const {
						project: { value: projectId },
						workspace: workspaceId,
					} = canManage.reach;
					const target = yield* takeAccessRequest(canManage, requestId);
					if (decision === "deny") return yield* outbox.publish(yield* approvalsChanged(projectId));
					const change = { workspaceId, projectId, actorId: manager.userId };
					if (target.botId) {
						yield* store.addBot({ ...change, botId: target.botId });
					} else if (
						!target.memberId ||
						!(yield* store.addMember({ ...change, memberId: target.memberId }))
					) {
						return yield* new NotInWorkspace();
					}
					yield* membersChanged(change);
				}),
			),

		listingEmail: (lock, _sender, reach, memberId) =>
			operation(
				"listingEmail",
				Effect.gen(function* () {
					const { email, path } = yield* listingFor(lock, reach, memberId);
					return {
						from,
						to: [{ email }],
						subject: "A project on Sugabots",
						text: `${webAppUrl}${path}`,
					} satisfies Email.Message;
				}),
			),

		addMember: (canChange, member) =>
			operation(
				"addMember",
				Effect.gen(function* () {
					yield* Transaction;
					const change = memberChange(canChange, member.value);
					if (!(yield* store.addMember(change))) return yield* new NotInWorkspace();
					yield* membersChanged(change);
				}),
			),

		changeRole: (canChange, member, role) =>
			operation(
				"changeRole",
				Effect.gen(function* () {
					const change = memberChange(canChange, member.value);
					yield* store.changeRole(change, role);
					yield* membersChanged(change);
				}),
			),

		removeMember: (canChange, member) =>
			operation("removeMember", removeProjectMember(canChange, member.value)),

		leave: (canLeave) =>
			operation("leave", removeProjectMember(canLeave, canLeave.member.actor.memberId)),

		join: (lock, canJoin, _approved) =>
			operation(
				"join",
				Effect.gen(function* () {
					yield* Transaction;
					yield* holdTurnOf(lock.principal.value, "update");
					const { member } = canJoin;
					const joined = yield* store.join(
						canJoin.workspace,
						canJoin.project.value,
						member.actor.memberId,
					);
					if (!joined) return yield* new ResourceHidden({ resource: "project" });
					yield* recordTurnProjectGrant(lock.principal.value, joined.id);
					yield* membersChanged({
						workspaceId: canJoin.workspace,
						projectId: canJoin.project.value,
					});
					return yield* projectAfterChange(joined, {
						...member,
						projectRole: member.projectRole ?? "contributor",
					});
				}),
			),

		bots: (reach) => operation("bots", projectBots(reach.project.value, viewerOf(reach))),

		addBot: (lock, canChange, bot, _approved) =>
			operation(
				"addBot",
				Effect.gen(function* () {
					yield* Transaction;
					yield* holdTurnOf(lock.principal.value);
					const { reach } = canChange;
					const change = {
						workspaceId: reach.workspace,
						projectId: reach.project.value,
						botId: bot.bot.value,
						actorId: canChange.member.actor.memberId,
					};
					yield* store.addBot(change);
					yield* membersChanged(change);
				}),
			),

		removeBot: (canChange, bot) =>
			operation(
				"removeBot",
				Effect.gen(function* () {
					yield* Transaction;
					const { reach } = canChange;
					const change = {
						workspaceId: reach.workspace,
						projectId: reach.project.value,
						botId: bot.value,
						actorId: canChange.member.actor.memberId,
					};
					yield* store.removeBot(change);
					yield* membersChanged(change);
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps.pipe(Layer.provide(ProjectStore.layer));

/**
 * Who a view is shown to, with what they may do: the member acting, or for a
 * principal acting for no member, such as an automation's run, nobody, who may
 * do nothing and has pinned nothing.
 */
function viewerOf<P, J>(reach: ReachesProject<P, J>): Actor {
	const member = memberActing(reach.as);
	return member ? workspaceActor(reach.principal.value, member.actor) : NOBODY;
}

/** A viewer with no role, whose id is no member's. */
const NOBODY: Actor = {
	memberId: "00000000-0000-0000-0000-000000000000",
	workspaceRole: undefined,
};
