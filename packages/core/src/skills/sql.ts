import type { SkillVisibility } from "@sugabots/contracts/skills";
import { sql } from "drizzle-orm";
import {
	index,
	integer,
	primaryKey as keyOf,
	pgTable,
	text,
	uniqueIndex,
	uuid,
} from "drizzle-orm/pg-core";
import { primaryKey, stamp, updatedStamp } from "../database/sql.ts";
import { bot, member, workspace } from "../workspaces/sql.ts";

export const skill = pgTable(
	"skill",
	{
		id: primaryKey(),
		workspaceId: uuid("workspace_id")
			.notNull()
			.references(() => workspace.id, { onDelete: "cascade" }),
		createdById: uuid("created_by_id").references(() => member.id, { onDelete: "set null" }),
		name: text("name").notNull(),
		visibility: text("visibility").$type<SkillVisibility>().notNull(),
		currentVersion: integer("current_version").notNull(),
		updatedAt: updatedStamp("updated_at"),
	},
	(table) => [
		uniqueIndex("skill_public_name_idx")
			.on(table.workspaceId, table.name)
			.where(sql`${table.visibility} = 'public'`),
		uniqueIndex("skill_creator_name_idx").on(table.workspaceId, table.createdById, table.name),
	],
);

export type SkillRow = typeof skill.$inferSelect;

export const skillVersion = pgTable(
	"skill_version",
	{
		id: primaryKey(),
		skillId: uuid("skill_id")
			.notNull()
			.references(() => skill.id, { onDelete: "cascade" }),
		number: integer("number").notNull(),
		name: text("name").notNull(),
		description: text("description").notNull(),
		authorId: uuid("author_id").references(() => member.id, { onDelete: "set null" }),
		createdAt: stamp("created_at"),
	},
	(table) => [uniqueIndex("skill_version_number_idx").on(table.skillId, table.number)],
);

export const botSkill = pgTable(
	"bot_skill",
	{
		botId: uuid("bot_id")
			.notNull()
			.references(() => bot.id, { onDelete: "cascade" }),
		skillId: uuid("skill_id")
			.notNull()
			.references(() => skill.id, { onDelete: "cascade" }),
	},
	(table) => [
		keyOf({ columns: [table.botId, table.skillId] }),
		index("bot_skill_skill_idx").on(table.skillId),
	],
);
