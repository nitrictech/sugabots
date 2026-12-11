import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import type { SkillBot, SkillSummary, SkillVersion } from "@sugabots/contracts/skills";
import { and, desc, eq, lte, ne, type SQL, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Effect } from "effect";
import type { Actor } from "../authorization/permissions.ts";
import { type Executor, query } from "../database/database.ts";
import { bot, botSkill, member, type SkillRow, skill, skillVersion } from "../database/schema.ts";
import { skillPermissionsShown } from "../proofs/shown-permissions.ts";
import {
	visibleMemberFacingBotFilter,
	visibleMemberFacingBots,
} from "../workspaces/bots/bot-reads.ts";

export const visibleSkillBots = (workspaceId: string, viewer: Actor | undefined) =>
	viewer
		? visibleMemberFacingBots(workspaceId, viewer).pipe(
				Effect.map((bots): SkillBot[] => bots.map(({ id, name }) => ({ id, name }))),
			)
		: Effect.succeed([]);

const creator = alias(member, "skill_creator");
const editor = alias(member, "skill_editor");
const summaryQuery = (db: Executor, usedBy: SQL<SkillBot[]>) =>
	db
		.select({
			skill,
			createdBy: { id: creator.id, name: creator.name, email: creator.email, image: creator.image },
			lastEditedBy: { id: editor.id, name: editor.name, email: editor.email, image: editor.image },
			description: skillVersion.description,
			usedBy,
		})
		.from(skill)
		.innerJoin(
			skillVersion,
			and(eq(skillVersion.skillId, skill.id), eq(skillVersion.number, skill.currentVersion)),
		)
		.leftJoin(creator, eq(creator.id, skill.createdById))
		.leftJoin(editor, eq(editor.id, skillVersion.authorId));

const botsUsingSkill = (workspace: string, viewer: Actor | undefined, excludingBot?: string) => {
	if (!viewer) return sql<SkillBot[]>`'[]'::json`;
	return sql<SkillBot[]>`coalesce((
		select json_agg(json_build_object('id', ${bot.id}, 'name', ${bot.name})
			order by ${bot.name}, ${bot.id})
		from ${botSkill}
		join ${bot} on ${bot.id} = ${botSkill.botId}
		where ${and(
			eq(botSkill.skillId, skill.id),
			visibleMemberFacingBotFilter(workspace, viewer),
			excludingBot === undefined ? undefined : ne(bot.id, excludingBot),
		)}
	), '[]'::json)`;
};

export const summarizeSkills = (
	workspace: string,
	viewer: Actor | undefined,
	condition: SQL | undefined,
	excludingBot?: string,
) =>
	query((db) =>
		summaryQuery(db, botsUsingSkill(workspace, viewer, excludingBot))
			.where(and(eq(skill.workspaceId, workspace), condition))
			.orderBy(desc(skill.updatedAt), skill.id),
	).pipe(
		Effect.map((rows) =>
			rows.map(
				({ skill, createdBy, lastEditedBy, description, usedBy }): SkillSummary => ({
					id: skill.id,
					name: skill.name,
					description,
					createdBy,
					lastEditedBy,
					visibility: skill.visibility,
					updatedAt: skill.updatedAt.toISOString(),
					version: skill.currentVersion,
					usedBy: { bots: usedBy, count: usedBy.length },
					permissions: skillPermissionsShown(viewer, skill),
				}),
			),
		),
	);

export const summarizeSkill = (row: SkillRow, viewer: Actor | undefined) =>
	summarizeSkills(
		row.workspaceId,
		viewer,
		and(eq(skill.id, row.id), eq(skill.currentVersion, row.currentVersion)),
	).pipe(
		Effect.flatMap(([summary]) =>
			summary ? Effect.succeed(summary) : new ResourceHidden({ resource: "skill" }),
		),
	);

export const skillVersions = (row: SkillRow, number?: number) =>
	query((db) =>
		db
			.select({
				version: skillVersion,
				author: { id: member.id, name: member.name, email: member.email, image: member.image },
			})
			.from(skillVersion)
			.leftJoin(member, eq(member.id, skillVersion.authorId))
			.where(
				and(
					eq(skillVersion.skillId, row.id),
					lte(skillVersion.number, row.currentVersion),
					number === undefined ? undefined : eq(skillVersion.number, number),
				),
			)
			.orderBy(desc(skillVersion.number)),
	);

export const showSkillVersion = ({
	version,
	author,
}: Effect.Success<ReturnType<typeof skillVersions>>[number]): SkillVersion => ({
	number: version.number,
	name: version.name,
	description: version.description,
	author,
	createdAt: version.createdAt.toISOString(),
});
