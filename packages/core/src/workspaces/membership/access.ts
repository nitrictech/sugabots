import type { BotAccess, WorkspaceAccessList } from "@sugabots/contracts";
import { and, asc, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query } from "../../database/database.ts";
import {
	bot,
	botManager,
	botMember,
	membership,
	project,
	projectBot,
	projectMember,
} from "../../database/schema.ts";
import { botForWorkspaceSettings, projectForWorkspaceSettings } from "../../proofs/facts.ts";
import type { CanManageWorkspace } from "../../proofs/workspace-permissions.ts";
import { creatorOf } from "../bots/bot.ts";
import { membershipOf } from "./member-reads.ts";

/** Select only administrative metadata, even when the administrator also has ordinary access. */
export const listAccess = <P, W>(canManage: CanManageWorkspace<P, W>) =>
	Effect.gen(function* () {
		const workspaceId = canManage.inWorkspace.workspace.value;
		const projects = yield* query((db) =>
			db
				.select({
					id: project.id,
					name: project.name,
					slug: project.slug,
					visibility: project.visibility,
					defaultBotId: project.leadBotId,
				})
				.from(project)
				.where(projectForWorkspaceSettings(workspaceId))
				.orderBy(asc(project.name)),
		);
		const bots = yield* query((db) =>
			db
				.select({
					id: bot.id,
					name: bot.name,
					handle: bot.handle,
					visibility: bot.visibility,
					model: bot.model,
					createdBy: creatorOf(bot),
					disabledToolCount: sql<number>`jsonb_array_length(${bot.disabledTools})`,
				})
				.from(bot)
				.where(botForWorkspaceSettings(workspaceId))
				.orderBy(asc(bot.name), asc(bot.handle)),
		);
		const roles = yield* query((db) =>
			db
				.select({
					projectId: projectMember.projectId,
					membershipId: membership.id,
					role: projectMember.role,
				})
				.from(projectMember)
				.innerJoin(membership, membershipOf(projectMember.workspaceId, projectMember.memberId))
				.where(eq(projectMember.workspaceId, workspaceId)),
		);
		const members = Map.groupBy(roles, (row) => row.projectId);
		const placements = yield* query((db) =>
			db
				.select({ projectId: projectBot.projectId, botId: projectBot.botId })
				.from(projectBot)
				.innerJoin(project, eq(project.id, projectBot.projectId))
				.innerJoin(bot, eq(bot.id, projectBot.botId))
				.where(and(projectForWorkspaceSettings(workspaceId), botForWorkspaceSettings(workspaceId))),
		);
		const projectBots = Map.groupBy(placements, (row) => row.projectId);
		const botMemberships = (table: typeof botManager | typeof botMember) =>
			query((db) =>
				db
					.select({ botId: table.botId, membershipId: membership.id })
					.from(table)
					.innerJoin(membership, membershipOf(table.workspaceId, table.memberId))
					.where(eq(table.workspaceId, workspaceId)),
			).pipe(Effect.map((rows) => Map.groupBy(rows, (row) => row.botId)));
		const managers = yield* botMemberships(botManager);
		const audiences = yield* botMemberships(botMember);
		return {
			projects: projects.map((row) => ({
				...row,
				members:
					members.get(row.id)?.map(({ membershipId, role }) => ({ membershipId, role })) ?? [],
				botIds: projectBots.get(row.id)?.map(({ botId }) => botId) ?? [],
			})),
			bots: bots.map(({ visibility, ...row }): BotAccess => {
				switch (visibility) {
					case "public":
						return {
							...row,
							visibility,
							managerMembershipIds:
								managers.get(row.id)?.map(({ membershipId }) => membershipId) ?? [],
						};
					case "private":
						return {
							...row,
							visibility,
							memberMembershipIds:
								audiences.get(row.id)?.map(({ membershipId }) => membershipId) ?? [],
						};
					default:
						return { ...row, visibility };
				}
			}),
		} satisfies WorkspaceAccessList;
	});
