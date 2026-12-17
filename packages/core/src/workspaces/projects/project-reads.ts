import type { MemberParticipant, ProjectMember } from "@sugabots/contracts";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { isSoleProjectManager, membersReachingProject } from "../../authorization/access.ts";
import { canBeProjectManager } from "../../authorization/permissions.ts";
import { memberColumns, toMember } from "../../chats/store/participants.ts";
import { query } from "../../database/database.ts";
import {
	bot,
	member,
	membership,
	project,
	projectBot,
	projectMember,
} from "../../database/schema.ts";
import { isUuid } from "../../ids/ids.ts";
import { actorOf, type MemberPlace } from "../../proofs/facts.ts";
import { membershipOf } from "../membership/member-reads.ts";
import { projectSeenAs } from "./project.ts";

/** An active membership for role changes and the caller's updated project. */
export const projectMembership = (workspaceId: string, projectId: string, memberId: string) =>
	Effect.gen(function* () {
		if (!isUuid(memberId)) return undefined;
		const [row] = yield* query((db) =>
			db
				.select({
					id: projectMember.id,
					role: projectMember.role,
					workspaceRole: membership.role,
					soleManager: isSoleProjectManager(),
				})
				.from(projectMember)
				.innerJoin(membership, membershipOf(projectMember.workspaceId, projectMember.memberId))
				.where(
					and(
						eq(projectMember.workspaceId, workspaceId),
						eq(projectMember.projectId, projectId),
						eq(projectMember.memberId, memberId),
					),
				),
		);
		return row;
	});

/** Only the project response needs to know whether the caller can leave. */
export const projectAfterChange = (row: typeof project.$inferSelect, place: MemberPlace) =>
	Effect.gen(function* () {
		if (place.projectRole !== "manager") return projectSeenAs(row, place, false);
		const manager = yield* projectMembership(row.workspaceId, row.id, place.actor.memberId);
		return projectSeenAs(row, place, manager?.soleManager ?? true);
	});

/** Show the same eligibility and last-Manager limits the write enforces. */
export const projectMembers = (projectId: string) =>
	query((db) =>
		db
			.select({
				memberId: member.id,
				name: member.name,
				email: member.email,
				image: member.image,
				role: projectMember.role,
				workspaceRole: membership.role,
				soleManager: isSoleProjectManager(),
			})
			.from(projectMember)
			.innerJoin(member, eq(member.id, projectMember.memberId))
			.innerJoin(membership, membershipOf(projectMember.workspaceId, projectMember.memberId))
			.where(eq(projectMember.projectId, projectId))
			.orderBy(asc(member.name)),
	).pipe(
		Effect.map((rows): ProjectMember[] =>
			rows.map(({ workspaceRole, soleManager, ...member }) => ({
				...member,
				canBeManager: canBeProjectManager(workspaceRole),
				removable: !soleManager,
			})),
		),
	);

/** The members who reach the project (see `membersReachingProject`), by name. */
export const membersReachingProjectNamed = (projectId: string) =>
	query((db) =>
		db.query.member.findMany({
			...memberColumns,
			where: {
				RAW: (member) => sql`${member.id} in (${membersReachingProject(sql`${projectId}`)})`,
			},
			orderBy: { name: "asc" },
		}),
	).pipe(Effect.map((members): MemberParticipant[] => members.map(toMember)));

/**
 * How many members and bots are in each of the projects `projectIds`, counted
 * as the project's members list and bots list would list them.
 */
const projectHeadcounts = (projectIds: readonly string[]) =>
	Effect.gen(function* () {
		const members = yield* query((db) =>
			db
				.select({ projectId: projectMember.projectId, count: count() })
				.from(projectMember)
				.innerJoin(membership, membershipOf(projectMember.workspaceId, projectMember.memberId))
				.where(inArray(projectMember.projectId, [...projectIds]))
				.groupBy(projectMember.projectId),
		);
		const bots = yield* query((db) =>
			db
				.select({ projectId: projectBot.projectId, count: count() })
				.from(projectBot)
				.innerJoin(bot, eq(bot.id, projectBot.botId))
				.where(and(inArray(projectBot.projectId, [...projectIds]), isNull(bot.systemBotKey)))
				.groupBy(projectBot.projectId),
		);
		const memberCounts = new Map(members.map((row) => [row.projectId, row.count]));
		const botCounts = new Map(bots.map((row) => [row.projectId, row.count]));
		return (projectId: string) => ({
			memberCount: memberCounts.get(projectId) ?? 0,
			botCount: botCounts.get(projectId) ?? 0,
		});
	});

/**
 * The id of the bot's default project, where its own chats are. Every bot
 * but a system bot has one from the moment it is made.
 */
export const defaultProjectOf = (botId: string) =>
	query((db) =>
		db
			.select({ id: project.id })
			.from(project)
			.where(and(eq(project.defaultOfBotId, botId), isNull(project.personalMemberId)))
			.limit(1),
	).pipe(
		Effect.flatMap(([row]) =>
			row ? Effect.succeed(row.id) : Effect.die(new Error(`Bot ${botId} has no default project`)),
		),
	);

/**
 * The projects of the workspace `workspaceId` that `memberId` is in, and the
 * public ones they could join, by name, as they see them, each with its lead's
 * handle, read with it. Each says how many members and bots are in it where
 * they may list them, as its own lists would.
 */
export const projectsListedTo = (workspaceId: string, memberId: string) =>
	Effect.gen(function* () {
		const rows = yield* query((db) =>
			db
				.select({
					project,
					role: membership.role,
					projectRole: projectMember.role,
					soleManager: isSoleProjectManager(),
					leadHandle: bot.handle,
				})
				.from(project)
				.leftJoin(bot, eq(bot.id, project.leadBotId))
				.innerJoin(membership, membershipOf(project.workspaceId, memberId))
				.leftJoin(
					projectMember,
					and(eq(projectMember.projectId, project.id), eq(projectMember.memberId, memberId)),
				)
				.where(
					and(
						eq(project.workspaceId, workspaceId),
						eq(project.deleting, false),
						isNull(project.defaultOfBotId),
						sql`(${project.visibility} = 'public' or ${projectMember.id} is not null)`,
					),
				)
				.orderBy(asc(project.name)),
		);
		const listed = rows.map(({ project, role, projectRole, soleManager, leadHandle }) => ({
			project: projectSeenAs(project, { actor: actorOf(memberId, role), projectRole }, soleManager),
			leadHandle,
		}));
		const headcountOf = yield* projectHeadcounts(
			listed
				.filter(({ project }) => project.permissions.resources.readHistory)
				.map(({ project }) => project.id),
		);
		return listed.map(({ project, leadHandle }) => ({
			project: project.permissions.resources.readHistory
				? { ...project, ...headcountOf(project.id) }
				: project,
			leadHandle,
		}));
	});
