import {
	canBeManager,
	type ProjectAccessRequest,
	streamEvent,
	userStream,
	WORKSPACE_ROLES,
} from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { InputOf } from "@sugabots/contracts/operations";
import { and, count, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Effect } from "effect";
import { type Executor, query, Transaction } from "../../database/database.ts";
import {
	bot,
	memberHandle,
	membership,
	project,
	projectMember,
	projectAccessRequest as request,
	user,
	workspace,
} from "../../database/schema.ts";
import { mayJoin } from "../../proofs/can-join-project.ts";
import { actorOf, botForWorkspaceSettings, projectHasBot, roleIn } from "../../proofs/facts.ts";
import type { CanChangeProjectMembers } from "../../proofs/project-permissions.ts";
import type { ReachSet } from "../../proofs/reach-set.ts";
import type { ReachesProject } from "../../proofs/reaches-project.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";
import { projectPath } from "../../server-settings/web-app-paths.ts";
import { membershipOf } from "../membership/member-reads.ts";
import { projectMembership } from "./project-reads.ts";

export type Target = InputOf<"projects.requestAccess">["target"];

/** Check the target in this workspace even if the sender also belongs to another one. */
export const requestAddition = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	sender: SignedInUser<P>,
	reach: ReachesProject<P, J>,
	target: Target,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		const workspaceId = lock.workspace.value;
		const projectId = reach.project.value;
		if (reach.facts.defaultOf || reach.workspace !== workspaceId)
			return yield* new ResourceHidden({ resource: "project" });
		if (target.kind === "bot") {
			const [shared] = yield* query((db) =>
				db
					.select({ id: bot.id })
					.from(bot)
					.where(
						and(
							eq(bot.id, target.id),
							eq(bot.visibility, "public"),
							botForWorkspaceSettings(workspaceId),
						),
					),
			);
			if (!shared || (yield* query((db) => projectHasBot(db, projectId, target.id))))
				return yield* new ResourceHidden({ resource: "bot" });
		} else if (
			!(yield* query((db) => roleIn(db, workspaceId, target.id))) ||
			(yield* projectMembership(workspaceId, projectId, target.id))
		) {
			return yield* new ResourceHidden({ resource: "membership" });
		}
		const [created] = yield* query((db) =>
			db
				.insert(request)
				.values({
					workspaceId,
					projectId,
					requestedById: sender.userId,
					...(target.kind === "bot" ? { botId: target.id } : { memberId: target.id }),
				})
				.onConflictDoNothing()
				.returning({ id: request.id }),
		);
		return created ? yield* approvalsChanged(projectId) : [];
	});

/** Refresh only Managers' lists. The event carries no project or target details. */
export const approvalsChanged = (projectId: string) =>
	query((db) =>
		db
			.select({ id: projectMember.memberId })
			.from(projectMember)
			.innerJoin(membership, membershipOf(projectMember.workspaceId, projectMember.memberId))
			.where(and(eq(projectMember.projectId, projectId), eq(projectMember.role, "manager"))),
	).pipe(
		Effect.map((managers) =>
			managers.map(({ id }) => ({
				stream: userStream(id),
				event: streamEvent("approvals.changed", {}),
			})),
		),
	);

/** A decision consumes exactly the pending request shown, including when it is a refusal. */
export const takeAccessRequest = <P, J>(
	canManage: CanChangeProjectMembers<P, J>,
	requestId: string,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		const [taken] = yield* query((db) =>
			db
				.delete(request)
				.where(and(eq(request.projectId, canManage.reach.project.value), eq(request.id, requestId)))
				.returning({ memberId: request.memberId, botId: request.botId }),
		);
		if (!taken) return yield* new ResourceHidden({ resource: "approval" });
		return taken;
	});

/** The recipient's own discovery permission decides whether a listing link may leave the project. */
export const listingFor = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	reach: ReachesProject<P, J>,
	memberId: string,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		const [row] = yield* query((db) =>
			db
				.select({
					email: user.email,
					role: membership.role,
					workspace: workspace.slug,
					project: project.slug,
				})
				.from(project)
				.innerJoin(workspace, eq(workspace.id, project.workspaceId))
				.innerJoin(membership, membershipOf(project.workspaceId, memberId))
				.innerJoin(user, eq(user.id, membership.userId))
				.leftJoin(
					projectMember,
					and(eq(projectMember.projectId, project.id), eq(projectMember.memberId, memberId)),
				)
				.where(
					and(
						eq(project.id, reach.project.value),
						eq(project.workspaceId, lock.workspace.value),
						isNull(projectMember.id),
					),
				),
		);
		if (!row || !mayJoin({ actor: actorOf(memberId, row.role), projectRole: null }, reach.facts))
			return yield* new ResourceHidden({ resource: "project" });
		return { email: row.email, path: projectPath(row.workspace, row.project) };
	});

/** Only current Managers can see a pending request and only while its target is eligible. */
function pendingRequests(db: Executor, workspaceId: string, managerId: string) {
	const sender = alias(user, "sender");
	const target = alias(membership, "target");
	return db
		.select({
			id: request.id,
			projectId: project.id,
			projectName: project.name,
			projectSlug: project.slug,
			requestedBy: sender.name,
			botId: request.botId,
			name: sql<string>`coalesce(${bot.name}, ${user.name})`,
			handle: sql<string>`coalesce(${bot.handle}, ${memberHandle.handle})`,
		})
		.from(request)
		.innerJoin(project, eq(project.id, request.projectId))
		.innerJoin(
			projectMember,
			and(eq(projectMember.projectId, request.projectId), eq(projectMember.memberId, managerId)),
		)
		.innerJoin(membership, membershipOf(request.workspaceId, managerId))
		.innerJoin(sender, eq(sender.id, request.requestedById))
		.leftJoin(
			target,
			and(
				eq(target.workspaceId, request.workspaceId),
				eq(target.userId, request.memberId),
				eq(target.leaving, false),
			),
		)
		.leftJoin(user, eq(user.id, target.userId))
		.leftJoin(
			memberHandle,
			and(
				eq(memberHandle.workspaceId, request.workspaceId),
				eq(memberHandle.userId, target.userId),
			),
		)
		.leftJoin(bot, eq(bot.id, request.botId))
		.where(
			and(
				eq(request.workspaceId, workspaceId),
				eq(project.deleting, false),
				eq(projectMember.role, "manager"),
				inArray(membership.role, WORKSPACE_ROLES.filter(canBeManager)),
				or(
					isNotNull(target.id),
					and(eq(bot.visibility, "public"), botForWorkspaceSettings(workspaceId)),
				),
			),
		);
}

export const accessRequestsFor = <P, W>(reach: ReachSet<P, W>) =>
	Effect.gen(function* () {
		const principal = reach.principal.value;
		if (principal._tag !== "UserSession") return [];
		const rows = yield* query((db) =>
			pendingRequests(db, reach.workspace.value, principal.userId).orderBy(request.id),
		);
		return rows.map(
			({ botId, ...row }): ProjectAccessRequest => ({ ...row, kind: botId ? "bot" : "member" }),
		);
	});

/** The sidebar only needs a count, even when a Manager has many requests to review. */
export const accessRequestCount = <P, W>(reach: ReachSet<P, W>) =>
	Effect.gen(function* () {
		const principal = reach.principal.value;
		if (principal._tag !== "UserSession") return 0;
		const [row] = yield* query((db) =>
			db
				.select({ total: count() })
				.from(pendingRequests(db, reach.workspace.value, principal.userId).as("pending")),
		);
		return row?.total ?? 0;
	});
