export * as Membership from "./membership.ts";

import {
	type AssignableWorkspaceRole,
	type CurrentUser,
	INVITATION_LIFETIME_DAYS,
	type InvitationPreview,
	type ManagerReplacement,
	type Membership,
	type MembershipDeparture,
	type NewWorkspaceInvitation,
	type RequiredReplacement,
	streamEvent,
	type Workspace,
	type WorkspaceAccess,
	type WorkspaceAccessList,
	type WorkspaceDetails,
	type WorkspaceInvitation,
	type WorkspacePin,
	type WorkspaceRole,
	workspaceStream,
} from "@sugabots/contracts";
import type { LastBotManager } from "@sugabots/contracts/errors/bots";
import type { ComputerMadeMeanwhile } from "@sugabots/contracts/errors/computers";
import type { LastProjectManager } from "@sugabots/contracts/errors/projects";
import { ActionForbidden, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import {
	AlreadyInvited,
	AlreadyInWorkspace,
	EmailUnverified,
	type InvalidManagerReplacements,
	MembershipRemovalPending,
	OwnerStays,
	SlugShapedLikeUuid,
	SlugTaken,
	WorkspaceAddressUnavailable,
} from "@sugabots/contracts/errors/workspace";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { Context, DateTime, Duration, Effect, Layer } from "effect";
import { AutomationSettlement } from "../../chats/automations/settlement.ts";
import { pauseDepartingMembersAutomations } from "../../chats/automations/store.ts";
import { Turns } from "../../chats/turns/turns.ts";
import { ProjectComputers } from "../../computers/project-computers.ts";
import {
	afterCommit,
	query,
	queryCatching,
	serviceOperations,
	Transaction,
	transaction,
	writtenRow,
} from "../../database/database.ts";
import { isUniqueViolation } from "../../database/errors.ts";
import { Audience } from "../../database/events/audience.ts";
import { EventOutbox } from "../../database/events/outbox.ts";
import { bot, invitation, membership, user, workspace } from "../../database/schema.ts";
import { Email } from "../../email/email.ts";
import { Ids, isUuid } from "../../ids/ids.ts";
import type { CanCancelInvitation } from "../../proofs/can-cancel-invitation.ts";
import type { DeletionStarted, ProjectDeletionStarted } from "../../proofs/deletion-started.ts";
import type { HoldsInvitation } from "../../proofs/holds-invitation.ts";
import {
	type CanChangeRole,
	type CanDeleteWorkspace,
	type CanHandOverOwnership,
	type CanInvite,
	type CanLeaveWorkspace,
	type CanRemoveMember,
	mayHandle,
} from "../../proofs/membership-changes.ts";
import type { Named } from "../../proofs/proof.ts";
import { workspacePermissionsShown } from "../../proofs/shown-permissions.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";
import type { CanManageWorkspace, CanReadWorkspace } from "../../proofs/workspace-permissions.ts";
import { MemberSignIns } from "../../providers/member-sign-ins.ts";
import { offeredModels } from "../../providers/model-providers/model-provider-reads.ts";
import { ModelProviderStore } from "../../providers/model-providers/model-provider-store.ts";
import { SearchProviderStore } from "../../providers/search-providers/search-provider-store.ts";
import { ServerSettings } from "../../server-settings/server-settings.ts";
import { invitationPath } from "../../server-settings/web-app-paths.ts";
import { pinsChanged } from "../../streams/pins-changed.ts";
import { reachChanged } from "../../streams/reach-changes.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { BotStore } from "../bots/bot-store.ts";
import { StarterBots } from "../bots/starter-bots.ts";
import { pinsForMember } from "../pins.ts";
import { ProjectStore } from "../projects/project-store.ts";
import { listAccess } from "./access.ts";
import { assignReplacements, requiredReplacements } from "./manager-replacements.ts";
import { assistantProjectsFor, membershipOf } from "./member-reads.ts";

/**
 * The workspaces members are in, who else is, and who is invited, for
 * operations that have proved what each call needs. Each method takes the
 * workspace and the members it acts on from its proofs.
 *
 * A change to who is in a workspace, or who is invited, is proved under the
 * workspace's lock (see `HoldsWorkspaceLock`): its proofs can be made only
 * there, and it demands the transaction that holds the lock, so it commits
 * with it. A change to who is in it records a `reach.changed` event there
 * too, as does deleting it.
 */
export interface Interface {
	/**
	 * Changes the user's name and records
	 * `member.changed` on the stream of each workspace they are in, whose
	 * members all see them.
	 */
	readonly rename: <P>(signedIn: SignedInUser<P>, name: string) => Effect.Effect<CurrentUser>;
	/** The workspaces the user is in, in the order they joined them. */
	readonly workspaces: <P>(signedIn: SignedInUser<P>) => Effect.Effect<readonly Workspace[]>;
	/** A workspace owned by the user, with its system bots, built-in providers and their Personal Assistant. */
	readonly create: <P>(
		signedIn: SignedInUser<P>,
		details: WorkspaceDetails,
	) => Effect.Effect<Workspace, SlugTaken | SlugShapedLikeUuid | WorkspaceAddressUnavailable>;
	readonly update: <P, W>(
		canManage: CanManageWorkspace<P, W>,
		details: WorkspaceDetails,
	) => Effect.Effect<
		Workspace,
		SlugTaken | SlugShapedLikeUuid | ResourceHidden | WorkspaceAddressUnavailable
	>;
	/** The reader's role in the workspace and what it lets them do there. */
	readonly access: <P, W>(
		member: SignedInUser<P>,
		canRead: CanReadWorkspace<P, W>,
	) => Effect.Effect<WorkspaceAccess>;
	/** Move an existing pin in the signed-in member's workspace sidebar. */
	readonly movePin: <P, W>(
		member: SignedInUser<P>,
		canRead: CanReadWorkspace<P, W>,
		pin: WorkspacePin,
		before: WorkspacePin | null,
	) => Effect.Effect<void, ResourceHidden>;
	readonly memberships: <P, W>(
		member: SignedInUser<P>,
		canRead: CanReadWorkspace<P, W>,
	) => Effect.Effect<readonly Membership[]>;
	readonly listAccess: <P, W>(
		canManage: CanManageWorkspace<P, W>,
	) => Effect.Effect<WorkspaceAccessList>;
	/** Gives the member the role their proof says. */
	readonly changeRole: <P, W, U>(
		canChange: CanChangeRole<P, W, U>,
	) => Effect.Effect<void, never, Transaction>;
	readonly requiredReplacements: <P, W, U>(
		canRemove: CanRemoveMember<P, W, U>,
	) => Effect.Effect<readonly RequiredReplacement[], never, Transaction>;
	/**
	 * Takes the member out. Their Personal Assistants, pins and project
	 * memberships go with them, and so does what signs in as them (see
	 * `MemberSignIns`). Approvals their Personal Assistants are waiting for
	 * are withdrawn first, since they were the only one who could decide them.
	 */
	readonly beginRemoval: <P, W, U>(
		lock: HoldsWorkspaceLock<P, W>,
		canRemove: CanRemoveMember<P, W, U>,
	) => Effect.Effect<MembershipDeparture, LastProjectManager | LastBotManager, Transaction>;
	/** Assigns only the Managers needed for this removal and commits both changes together. */
	readonly removeWithReplacements: <P, W, U>(
		lock: HoldsWorkspaceLock<P, W>,
		canRemove: CanRemoveMember<P, W, U>,
		replacements: readonly ManagerReplacement[],
	) => Effect.Effect<
		MembershipDeparture,
		LastProjectManager | LastBotManager | InvalidManagerReplacements,
		Transaction
	>;
	/**
	 * Takes the member leaving out, as a removal does. The owner stays until
	 * they have handed ownership over.
	 */
	readonly beginLeaving: <P, W>(
		lock: HoldsWorkspaceLock<P, W>,
		canLeave: CanLeaveWorkspace<P, W>,
	) => Effect.Effect<
		MembershipDeparture,
		OwnerStays | LastProjectManager | LastBotManager,
		Transaction
	>;
	readonly finishRemoval: <P, W, J>(
		lock: HoldsWorkspaceLock<P, W>,
		started: ProjectDeletionStarted<W, J, "membership">,
	) => Effect.Effect<void, ComputerMadeMeanwhile, Transaction>;
	/** Appoints the new Owner and makes the outgoing Owner an Admin atomically. */
	readonly handOverOwnership: <P, W, U>(
		canHandOver: CanHandOverOwnership<P, W, U>,
	) => Effect.Effect<void, never, Transaction>;
	/** The invitations still waiting to be accepted. */
	readonly invitations: <P, W>(
		canManage: CanManageWorkspace<P, W>,
	) => Effect.Effect<readonly WorkspaceInvitation[]>;
	/** Invites `invitation.email` with the role the proof allows, and emails them once that commits. */
	readonly invite: <P, W>(
		canInvite: CanInvite<P, W>,
		invitation: Omit<NewWorkspaceInvitation, "role">,
	) => Effect.Effect<
		WorkspaceInvitation,
		ActionForbidden | AlreadyInWorkspace | AlreadyInvited | MembershipRemovalPending,
		Transaction
	>;
	/** Cancels the invitation, still pending in the workspace with the role the proof allows. */
	readonly cancelInvitation: <P, W, I>(
		addressed: Named<I, string>,
		canCancel: CanCancelInvitation<P, W, I>,
	) => Effect.Effect<void, ResourceHidden, Transaction>;
	/** The invitation as its holder sees it before accepting. */
	readonly invitation: <P, I>(
		holds: HoldsInvitation<P, I>,
	) => Effect.Effect<InvitationPreview, never, Transaction>;
	/** Lets the invitation's holder in, with their Personal Assistant. */
	readonly accept: <P, I>(
		holds: HoldsInvitation<P, I>,
	) => Effect.Effect<{ workspaceId: string }, ResourceHidden, Transaction>;
	/**
	 * The workspace of an invitation the member can't hold: one they accepted,
	 * while they are still in its workspace, so its link leads back in. One
	 * addressed to them that waits for them to verify their address says so;
	 * anything else is hidden.
	 */
	readonly alreadyAccepted: <P, I>(
		signedIn: SignedInUser<P>,
		invitation: Named<I, string>,
	) => Effect.Effect<{ workspaceId: string }, ResourceHidden | EmailUnverified>;
	readonly beginDeletion: <P, W>(
		canDelete: CanDeleteWorkspace<P, W>,
	) => Effect.Effect<void, never, Transaction>;
	readonly delete: <W>(
		started: DeletionStarted<W>,
	) => Effect.Effect<void, ComputerMadeMeanwhile, Transaction>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Membership") {
	declare readonly [Tier]: "process";
}

/** What making a workspace and letting a member in are built from. */
type Provisioning =
	| BotStore.Service
	| SearchProviderStore.Service
	| ModelProviderStore.Service
	| StarterBots.Service;

/** Only the directory can allocate a workspace or a globally unique slug.
 * Local tests and seeds can provision a database directly.
 */
export type Hosting =
	| {
			readonly kind: "directory";
			readonly create: (
				ownerId: string,
				details: WorkspaceDetails,
			) => Promise<Workspace | undefined>;
	  }
	| { readonly kind: "workspace"; readonly reserveSlug: (slug: string) => Promise<boolean> };
export const Host = Context.Reference<Hosting | undefined>("@sugabots/core/Membership/Host", {
	defaultValue: () => undefined,
});

function confirmAddress<A>(request: () => Promise<A>) {
	return Effect.tryPromise(request).pipe(
		Effect.tapError((error) => Effect.logWarning("Could not confirm workspace address", error)),
		Effect.mapError(() => new WorkspaceAddressUnavailable()),
	);
}

export const make = Effect.gen(function* () {
	const host = yield* Host;
	const operation = yield* serviceOperations<Interface>("Membership");
	const email = yield* Email.Service;
	const serverSettings = yield* ServerSettings.Service;
	const sender = yield* Email.transactionalSender;
	const projects = yield* ProjectStore.Service;
	const memberSignIns = yield* MemberSignIns.Service;
	const ids = yield* Ids.Service;
	const outbox = yield* EventOutbox.Service;
	const withdrawals = yield* Turns.ApprovalWithdrawals.Service;
	const runs = yield* AutomationSettlement.Service;

	/** Records, in the transaction that changed it, that `memberId`'s place in the workspace changed. */
	const membershipChanged = (workspaceId: string, memberId: string) =>
		outbox.publish([reachChanged(workspaceId, { kind: "membership", memberId })]);
	const provisioning = yield* Effect.context<Provisioning>();

	const deleteMembership = ({ workspaceId, memberId }: { workspaceId: string; memberId: string }) =>
		query((db) =>
			db
				.delete(membership)
				.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
		);

	const forgetDepartingMember = <P, W>(lock: HoldsWorkspaceLock<P, W>, memberId: string) =>
		Effect.gen(function* () {
			const departing = { workspaceId: lock.workspace.value, memberId };
			yield* memberSignIns.forget(departing);
			const automationIds = yield* pauseDepartingMembersAutomations(departing);
			if (automationIds.length) yield* runs.stopForRemoval(lock, { automationIds });
		});

	const revokeMembership = (departing: { workspaceId: string; memberId: string }) =>
		Effect.gen(function* () {
			const { workspaceId, memberId } = departing;
			yield* query((db) =>
				db
					.update(membership)
					.set({ leaving: true })
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
			);
			yield* membershipChanged(workspaceId, memberId);
		});

	const recordDeparture = <P, W>(
		lock: HoldsWorkspaceLock<P, W>,
		departing: { workspaceId: string; memberId: string; actorId: string },
	) =>
		Effect.gen(function* () {
			const { workspaceId, memberId } = departing;
			// A concurrent first provision needs a foreign-key lock on this membership.
			yield* query((db) =>
				db
					.select({ id: membership.id })
					.from(membership)
					.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
			);
			yield* projects.removeWorkspaceMember(departing);
			yield* BotStore.removeManager({ ...departing, botId: null });
			yield* revokeMembership(departing);
			// A deleted assistant's retained work belongs to the user when they rejoin.
			yield* query((db) =>
				db
					.update(bot)
					.set({ assistantOf: null })
					.where(
						and(
							eq(bot.workspaceId, workspaceId),
							eq(bot.assistantOf, memberId),
							eq(bot.deleted, true),
						),
					),
			);
			const assistants = yield* assistantProjectsFor(workspaceId, memberId);
			for (const assistant of assistants) {
				yield* projects.markDeleting(workspaceId, assistant.id);
			}
			// Before the membership goes, taking the assistants' turns with it.
			yield* withdrawals.afterAccessChange(lock);
			yield* forgetDepartingMember(lock, memberId);
			if (yield* anyHasComputer(workspaceId, assistants)) return { cleanupPending: true };
			yield* deleteMembership(departing);
			return { cleanupPending: false };
		});

	/**
	 * Whether any of `projects` still has a computer, locking those that have
	 * none so none is made before the membership's deletion takes them.
	 */
	const anyHasComputer = (workspaceId: string, projects: readonly { readonly id: string }[]) =>
		Effect.forEach(projects, ({ id: projectId }) =>
			ProjectComputers.lockWithoutComputer({ workspaceId, projectId }).pipe(
				Effect.as(false),
				Effect.catchTag("ComputerMadeMeanwhile", () => Effect.succeed(true)),
			),
		).pipe(Effect.map((pending) => pending.includes(true)));

	const sendInvitation = (
		invitationId: string,
		to: string,
		workspaceId: string,
		inviterId: string,
	) =>
		Effect.gen(function* () {
			const [details] = yield* query((db) =>
				db
					.select({
						workspaceName: workspace.name,
						inviterName: user.name,
						inviterEmail: user.email,
					})
					.from(workspace)
					.innerJoin(user, eq(user.id, inviterId))
					.where(eq(workspace.id, workspaceId)),
			);
			if (!details) return yield* Effect.die(new Error("The invitation's workspace is missing"));
			const link = `${serverSettings.webAppUrl}${invitationPath(invitationId)}`;
			yield* afterCommit(
				Effect.orDie(
					email.send({
						from: sender,
						to: [{ email: to }],
						replyTo: { email: details.inviterEmail, name: details.inviterName },
						subject: `${details.inviterName} invited you to ${details.workspaceName} on Sugabots`,
						text: `${details.inviterName} (${details.inviterEmail}) invited you to join the ${details.workspaceName} workspace.\n\nAccept: ${link}`,
					}),
				),
			);
		});

	const removeMember = <P, W, U>(
		lock: HoldsWorkspaceLock<P, W>,
		canRemove: CanRemoveMember<P, W, U>,
	) =>
		recordDeparture(lock, {
			workspaceId: canRemove.workspace.value,
			memberId: canRemove.member.value,
			actorId: canRemove.actorId,
		});

	return Service.of({
		rename: (signedIn, name) =>
			operation(
				"rename",
				transaction(
					Effect.gen(function* () {
						const renamed = yield* query((db) =>
							db.update(user).set({ name }).where(eq(user.id, signedIn.userId)).returning({
								id: user.id,
								email: user.email,
								name: user.name,
								image: user.image,
							}),
						).pipe(Effect.flatMap(writtenRow("user")));
						// The directory forwards profile changes through its durable
						// queue and the workspace publishes the event locally.
						if (host?.kind === "directory") return renamed;
						const memberships = yield* query((db) =>
							db
								.select({ workspaceId: membership.workspaceId })
								.from(membership)
								.where(and(eq(membership.userId, signedIn.userId), eq(membership.leaving, false))),
						);
						const changed = Audience.forWorkspace(
							streamEvent("member.changed", { memberId: renamed.id }),
						);
						yield* outbox.publish(
							memberships.map(({ workspaceId }) => ({
								stream: workspaceStream(workspaceId),
								event: changed,
							})),
						);
						return renamed;
					}),
				),
			),

		workspaces: (signedIn) =>
			operation(
				"workspaces",
				query((db) =>
					db
						.select(workspaceColumns)
						.from(membership)
						.innerJoin(workspace, eq(workspace.id, membership.workspaceId))
						.where(and(eq(membership.userId, signedIn.userId), eq(membership.leaving, false)))
						.orderBy(asc(membership.createdAt)),
				).pipe(Effect.map((rows) => rows.map(workspaceView))),
			),

		create: (signedIn, details) =>
			operation(
				"create",
				Effect.gen(function* () {
					yield* requireSlugUnlikeUuid(details.slug);

					if (host) {
						if (host.kind !== "directory")
							return yield* Effect.die(new Error("Only the directory creates workspaces"));
						const created = yield* confirmAddress(() => host.create(signedIn.userId, details));
						if (!created) return yield* new SlugTaken();
						return created;
					}
					return yield* createWorkspace(signedIn.userId, details).pipe(
						Effect.provideContext(provisioning),
					);
				}),
			),

		update: (canManage, details) =>
			operation(
				"update",
				transaction(
					Effect.gen(function* () {
						yield* requireSlugUnlikeUuid(details.slug);
						// Keep the local input gate closed until the rename commits.
						// An abandoned reservation can then be reconciled by a read
						// from this object, even after a lost acknowledgment.
						if (
							host?.kind === "workspace" &&
							!(yield* confirmAddress(() => host.reserveSlug(details.slug)))
						)
							return yield* new SlugTaken();
						const [updated] = yield* queryCatching(
							(db) =>
								db
									.update(workspace)
									.set(details)
									.where(eq(workspace.id, canManage.inWorkspace.workspace.value))
									.returning(workspaceColumns),
							(failure) => (isUniqueViolation(failure) ? new SlugTaken() : undefined),
						);
						if (!updated) return yield* new ResourceHidden({ resource: "workspace" });
						return workspaceView(updated);
					}),
				),
			),

		access: (_member, canRead) =>
			operation(
				"access",
				Effect.succeed({
					role: canRead.actor.workspaceRole,
					permissions: workspacePermissionsShown(canRead.actor),
				}),
			),

		movePin: (member, canRead, pin, before) =>
			operation(
				"movePin",
				transaction(
					Effect.gen(function* () {
						const workspaceId = canRead.inWorkspace.workspace.value;
						const pins = yield* pinsForMember(workspaceId, member.userId);
						if (!(yield* pins.move(pin, before))) return;
						yield* outbox.publish([
							pinsChanged(member.userId, workspaceId, "project"),
							pinsChanged(member.userId, workspaceId, "bot"),
						]);
					}),
				),
			),

		memberships: (_member, canRead) =>
			operation(
				"memberships",
				Effect.gen(function* () {
					const rows = yield* query((db) =>
						db
							.select({
								id: membership.id,
								role: membership.role,
								member: {
									id: user.id,
									email: user.email,
									name: user.name,
									image: user.image,
								},
								joinedAt: membership.createdAt,
							})
							.from(membership)
							.innerJoin(user, eq(user.id, membership.userId))
							.where(
								and(
									eq(membership.workspaceId, canRead.inWorkspace.workspace.value),
									eq(membership.leaving, false),
								),
							)
							.orderBy(asc(membership.createdAt)),
					);
					return rows.map((row) => ({ ...row, joinedAt: row.joinedAt.toISOString() }));
				}),
			),

		listAccess: (canManage) => operation("listAccess", listAccess(canManage)),

		changeRole: (canChange) =>
			operation(
				"changeRole",
				Effect.gen(function* () {
					yield* Transaction;
					const { change } = canChange;
					const workspaceId = canChange.workspace.value;
					yield* setRole(workspaceId, canChange.member.value, change.role);
					yield* membershipChanged(workspaceId, canChange.member.value);
				}),
			),

		requiredReplacements: (canRemove) =>
			operation("requiredReplacements", requiredReplacements(canRemove)),

		beginRemoval: (lock, canRemove) => operation("beginRemoval", removeMember(lock, canRemove)),

		removeWithReplacements: (lock, canRemove, replacements) =>
			operation(
				"removeWithReplacements",
				Effect.gen(function* () {
					const changes = yield* assignReplacements(canRemove, replacements);
					yield* outbox.publish(changes);
					return yield* removeMember(lock, canRemove);
				}),
			),

		beginLeaving: (lock, canLeave) =>
			operation(
				"beginLeaving",
				Effect.gen(function* () {
					yield* Transaction;
					if (canLeave.role === "owner") return yield* new OwnerStays();
					const leaving = {
						workspaceId: canLeave.workspace.value,
						memberId: canLeave.member,
						actorId: canLeave.member,
					};
					return yield* recordDeparture(lock, leaving);
				}),
			),

		finishRemoval: (lock, { workspace, project, targetId: memberId }) =>
			operation(
				"finishRemoval",
				Effect.gen(function* () {
					const workspaceId = workspace.value;
					const projectId = project.value;
					yield* Transaction;
					yield* ProjectComputers.lockWithoutComputer({ workspaceId, projectId });
					// Another of their Personal Assistants' computers is still being
					// destroyed; finishing that project's deletion finishes this.
					const others = (yield* assistantProjectsFor(workspaceId, memberId)).filter(
						(assistant) => assistant.id !== projectId,
					);
					if (yield* anyHasComputer(workspaceId, others)) return;
					// A backfilled departure may still have sign-ins and automations to clear.
					yield* forgetDepartingMember(lock, memberId).pipe(Effect.orDie);
					yield* deleteMembership({ workspaceId, memberId });
					yield* membershipChanged(workspaceId, memberId);
				}),
			),

		handOverOwnership: (canHandOver) =>
			operation(
				"handOverOwnership",
				Effect.gen(function* () {
					yield* Transaction;
					const { workspace, ownerId, member } = canHandOver;
					// The unique Owner index requires the outgoing Owner to step down first.
					yield* setRole(workspace.value, ownerId, "admin");
					yield* setRole(workspace.value, member.value, "owner");
					yield* membershipChanged(workspace.value, ownerId);
					yield* membershipChanged(workspace.value, member.value);
				}),
			),

		invitations: (canManage) =>
			operation(
				"invitations",
				Effect.gen(function* () {
					const rows = yield* query((db) =>
						db
							.select({
								id: invitation.id,
								email: invitation.email,
								role: invitation.role,
								expiresAt: invitation.expiresAt,
							})
							.from(invitation)
							.where(
								and(
									eq(invitation.workspaceId, canManage.inWorkspace.workspace.value),
									eq(invitation.status, "pending"),
								),
							)
							.orderBy(asc(invitation.createdAt)),
					);
					return rows.map(invitationView);
				}),
			),

		invite: (canInvite, invited) =>
			operation(
				"invite",
				Effect.gen(function* () {
					yield* Transaction;
					const workspaceId = canInvite.workspace.value;
					const { role, inviter } = canInvite;
					const inviterId = inviter.memberId;
					const address = invited.email.toLowerCase();
					const [existing] = yield* query((db) =>
						db
							.select({ leaving: membership.leaving })
							.from(membership)
							.innerJoin(user, eq(user.id, membership.userId))
							.where(
								and(
									eq(membership.workspaceId, workspaceId),
									eq(sql`lower(${user.email})`, address),
								),
							),
					);
					if (existing?.leaving) return yield* new MembershipRemovalPending();
					if (existing) return yield* new AlreadyInWorkspace();

					const now = yield* DateTime.now;
					const expiresAt = DateTime.toDate(
						DateTime.add(now, { milliseconds: Duration.toMillis(INVITATION_LIFETIME) }),
					);
					const [outstanding] = yield* query((db) =>
						db
							.select({ id: invitation.id, role: invitation.role })
							.from(invitation)
							.where(
								and(
									eq(invitation.workspaceId, workspaceId),
									eq(invitation.email, address),
									eq(invitation.status, "pending"),
									gt(invitation.expiresAt, DateTime.toDate(now)),
								),
							),
					);
					if (outstanding && !invited.resend) return yield* new AlreadyInvited();
					if (outstanding && !mayHandle(inviter, outstanding.role)) {
						return yield* new ActionForbidden({ proof: "CanInvite" });
					}

					const [row] = outstanding
						? yield* query((db) =>
								db
									.update(invitation)
									.set({ role, expiresAt, inviterId })
									.where(eq(invitation.id, outstanding.id))
									.returning(),
							)
						: yield* Effect.flatMap(
								// The id is the invitation link, so random v4 rather than the
								// partly guessable time-ordered v7 default.
								ids.random,
								(id) =>
									query((db) =>
										db
											.insert(invitation)
											.values({ id, workspaceId, email: address, role, inviterId, expiresAt })
											.returning(),
									),
							);
					if (!row) return yield* Effect.die(new Error("The invitation was not saved"));
					yield* sendInvitation(row.id, address, workspaceId, inviterId);
					return invitationView(row);
				}),
			),

		cancelInvitation: (addressed, canCancel) =>
			operation(
				"cancelInvitation",
				Effect.gen(function* () {
					yield* Transaction;
					const [canceled] = yield* query((db) =>
						db
							.update(invitation)
							.set({ status: "canceled" })
							.where(
								and(
									eq(invitation.id, addressed.value),
									eq(invitation.workspaceId, canCancel.workspace.value),
									eq(invitation.status, "pending"),
									// Sent again with another role since it was read, it needs proving again.
									eq(invitation.role, canCancel.role),
								),
							)
							.returning({ id: invitation.id }),
					);
					if (!canceled) return yield* new ResourceHidden({ resource: "invitation" });
				}),
			),

		invitation: (holds) =>
			operation(
				"invitation",
				Effect.gen(function* () {
					yield* Transaction;
					const [found] = yield* query((db) =>
						db
							.select({ workspaceName: workspace.name, inviterName: user.name })
							.from(invitation)
							.innerJoin(workspace, eq(workspace.id, invitation.workspaceId))
							.innerJoin(user, eq(user.id, invitation.inviterId))
							.where(eq(invitation.id, holds.invitation.value)),
					);
					if (!found) return yield* Effect.die(new Error("The invitation held is missing"));
					return { status: "pending" as const, ...found, role: holds.role };
				}),
			),

		accept: (holds) =>
			operation(
				"accept",
				Effect.gen(function* () {
					yield* Transaction;
					const [leaving] = yield* query((db) =>
						db
							.select({ id: membership.id })
							.from(membership)
							.where(
								and(
									eq(membership.workspaceId, holds.workspace),
									eq(membership.userId, holds.userId),
									eq(membership.leaving, true),
								),
							),
					);
					if (leaving) return yield* new ResourceHidden({ resource: "invitation" });
					yield* query((db) =>
						db
							.update(invitation)
							.set({ status: "accepted" })
							.where(eq(invitation.id, holds.invitation.value)),
					);
					yield* join(holds.workspace, holds.userId, holds.role).pipe(
						Effect.provideContext(provisioning),
					);
					yield* membershipChanged(holds.workspace, holds.userId);
					return { workspaceId: holds.workspace };
				}),
			),

		alreadyAccepted: (signedIn, addressed) =>
			operation(
				"alreadyAccepted",
				Effect.gen(function* () {
					const hidden = new ResourceHidden({ resource: "invitation" });
					const invitationId = addressed.value;
					if (!isUuid(invitationId)) return yield* hidden;
					const now = yield* DateTime.nowAsDate;
					const [found] = yield* query((db) =>
						db
							.select({
								status: invitation.status,
								expiresAt: invitation.expiresAt,
								workspaceId: invitation.workspaceId,
								stillIn: membership.id,
								emailVerified: user.emailVerified,
							})
							.from(invitation)
							.innerJoin(user, eq(user.id, signedIn.userId))
							.leftJoin(membership, membershipOf(invitation.workspaceId, user.id))
							.where(
								and(
									eq(invitation.id, invitationId),
									eq(invitation.email, sql`lower(${user.email})`),
								),
							),
					);
					if (!found) return yield* hidden;
					if (found.status === "accepted" && found.stillIn !== null) {
						return { workspaceId: found.workspaceId };
					}
					if (found.status === "pending" && found.expiresAt > now && !found.emailVerified) {
						return yield* new EmailUnverified();
					}
					return yield* hidden;
				}),
			),

		beginDeletion: (canDelete) =>
			operation(
				"beginDeletion",
				Effect.gen(function* () {
					yield* Transaction;
					const workspaceId = canDelete.workspace.value;
					const [started] = yield* query((db) =>
						db
							.update(workspace)
							.set({ deleting: true })
							.where(and(eq(workspace.id, workspaceId), eq(workspace.deleting, false)))
							.returning({ id: workspace.id }),
					);
					if (started) yield* outbox.publish([reachChanged(workspaceId, { kind: "workspace" })]);
				}),
			),

		delete: (started) =>
			operation(
				"delete",
				Effect.gen(function* () {
					yield* Transaction;
					const workspaceId = started.workspace.value;
					yield* ProjectComputers.lockWorkspaceWithoutComputers(workspaceId);
					yield* query((db) => db.delete(workspace).where(eq(workspace.id, workspaceId)));
					// Every stream in it proves again, and finds it gone.
					yield* outbox.publish([reachChanged(workspaceId, { kind: "workspace" })]);
				}),
			),
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

/** Shared by membership changes and the one-time workspace installation. */
export const provisioningLayer = Layer.mergeAll(
	StarterBots.layer,
	BotStore.layer,
	SearchProviderStore.layer,
	ModelProviderStore.layer,
);

export const layer = layerNoDeps.pipe(
	Layer.provide([
		provisioningLayer,
		ProjectStore.layer,
		MemberSignIns.layer,
		Turns.ApprovalWithdrawals.layer,
	]),
);

/**
 * Makes a workspace owned by `ownerId`, with its system bots, its default
 * search provider, its built-in model providers and the owner's Personal
 * Assistant: what `create` does once it has proved who asks. The seeds make
 * theirs with it, the way the app does.
 */
export const createWorkspace = (ownerId: string, details: WorkspaceDetails, allocatedId?: string) =>
	transaction(
		Effect.gen(function* () {
			const bots = yield* BotStore.Service;
			const searchProviders = yield* SearchProviderStore.Service;
			const modelProviders = yield* ModelProviderStore.Service;
			const [created] = yield* queryCatching(
				(db) =>
					db
						.insert(workspace)
						.values({ ...details, id: allocatedId })
						.returning(workspaceColumns),
				(failure) => (isUniqueViolation(failure) ? new SlugTaken() : undefined),
			);
			if (!created) return yield* Effect.die(new Error("The workspace was not created"));
			yield* query((db) =>
				db.insert(membership).values({ workspaceId: created.id, userId: ownerId, role: "owner" }),
			);
			yield* bots.createSystemBots({ workspaceId: created.id, createdById: ownerId });
			yield* searchProviders.provisionDefault(created.id, ownerId);
			yield* modelProviders.seedBuiltInProviders(created.id);
			// The owner's starter bot waits for a model, which finishing setup chooses.
			return workspaceView(created);
		}),
	);

/**
 * Lets `memberId` into the workspace with `role`, and gives them their
 * starter bot, on the workspace's default model, or on another the workspace
 * offers while it does not offer that one, or none while it offers none: what
 * accepting an invitation does once it is proved. Somebody let back in finds
 * the personal bots they left, so is given no other. Letting in somebody
 * already in it changes nothing. The seeds let their members in with it.
 */
export const join = (workspaceId: string, userId: string, role: AssignableWorkspaceRole) =>
	Effect.gen(function* () {
		const starterBots = yield* StarterBots.Service;
		const [joined] = yield* query((db) =>
			db
				.insert(membership)
				.values({ workspaceId, userId, role })
				.onConflictDoNothing()
				.returning({ id: membership.id }),
		);
		if (!joined) return;

		const { models, defaultModel } = yield* offeredModels(workspaceId);
		// The default goes unoffered while a failed test has its provider off.
		const model = models.some((offered) => offered.modelId === defaultModel)
			? defaultModel
			: models[0]?.modelId;
		if (!model) return;
		// Switched off since it was read: none, as while the workspace offers none.
		yield* starterBots
			.give({ workspaceId, memberId: userId, model })
			.pipe(Effect.catchTag("ModelNotEnabled", () => Effect.void));
	});

/** Gives `memberId` the role `role` in the workspace. */
function setRole(workspaceId: string, memberId: string, role: WorkspaceRole) {
	return query((db) =>
		db
			.update(membership)
			.set({ role })
			.where(and(eq(membership.workspaceId, workspaceId), eq(membership.userId, memberId))),
	);
}

/** The columns of a workspace the API describes, for `workspaceView`. */
const workspaceColumns = {
	id: workspace.id,
	name: workspace.name,
	slug: workspace.slug,
	setUpAt: workspace.setUpAt,
};

function workspaceView(row: Omit<Workspace, "setUpAt"> & { setUpAt: Date | null }): Workspace {
	return { ...row, setUpAt: row.setUpAt?.toISOString() ?? null };
}

const INVITATION_LIFETIME = Duration.days(INVITATION_LIFETIME_DAYS);

function requireSlugUnlikeUuid(slug: string) {
	return isUuid(slug) ? Effect.fail(new SlugShapedLikeUuid()) : Effect.void;
}

function invitationView(row: {
	id: string;
	email: string;
	role: AssignableWorkspaceRole | "viewer";
	expiresAt: Date;
}): WorkspaceInvitation {
	if (row.role === "viewer") throw new Error("A Viewer invitation cannot be pending");
	// Every send sets the expiry one lifetime ahead, so the last send is one lifetime before it.
	const sentAt = DateTime.subtractDuration(DateTime.makeUnsafe(row.expiresAt), INVITATION_LIFETIME);
	return {
		id: row.id,
		email: row.email,
		role: row.role,
		expiresAt: row.expiresAt.toISOString(),
		sentAt: DateTime.formatIso(sentAt),
	};
}
