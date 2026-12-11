import { SkillBotNameTaken, SkillNameTaken } from "@sugabots/contracts/errors/skills";
import type { SkillVisibility } from "@sugabots/contracts/skills";
import { and, eq, inArray, ne, not, or, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query, Transaction } from "../database/database.ts";
import { bot, botSkill, type SkillRow, skill } from "../database/schema.ts";
import { memberReachesSkill } from "../proofs/reaches-skill.ts";

export const requireSkillName = (
	workspaceId: string,
	creatorId: string | null,
	visibility: SkillVisibility,
	name: string,
	existingId?: string,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		const [clash] = yield* query((db) =>
			db
				.select({ id: skill.id })
				.from(skill)
				.where(
					and(
						eq(skill.workspaceId, workspaceId),
						eq(skill.name, name),
						existingId === undefined ? undefined : ne(skill.id, existingId),
						or(
							creatorId === null ? undefined : eq(skill.createdById, creatorId),
							visibility === "public" ? eq(skill.visibility, "public") : undefined,
						),
					),
				)
				.limit(1),
		);
		if (clash) return yield* new SkillNameTaken({ skillName: name });
	});

export const botsLosingPrivateSkill = (row: SkillRow) =>
	Effect.gen(function* () {
		yield* Transaction;
		const removed = yield* query((db) =>
			db
				.delete(botSkill)
				.where(
					and(
						eq(botSkill.skillId, row.id),
						inArray(
							botSkill.botId,
							db
								.select({ id: bot.id })
								.from(bot)
								.where(
									and(
										eq(bot.workspaceId, row.workspaceId),
										sql`(${bot.createdById} is distinct from ${row.createdById}::uuid
						or ${row.createdById}::uuid is null or ${bot.visibility} not in ('private', 'personal'))`,
									),
								),
						),
					),
				)
				.returning({ id: botSkill.botId }),
		);
		return new Set(removed.map(({ id }) => id));
	});

export const reserveBotSkillName = (
	workspaceId: string,
	targets: readonly string[],
	skillId: string,
	name: string,
	memberId: string,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		if (targets.length === 0) return;
		const clashes = yield* query((db) =>
			db
				.select({ botId: botSkill.botId, skillId: skill.id, visible: memberReachesSkill(memberId) })
				.from(botSkill)
				.innerJoin(skill, eq(skill.id, botSkill.skillId))
				.where(
					and(
						eq(skill.workspaceId, workspaceId),
						inArray(botSkill.botId, targets),
						ne(skill.id, skillId),
						eq(skill.name, name),
					),
				),
		);
		if (clashes.some(({ visible }) => visible))
			return yield* new SkillBotNameTaken({ skillName: name });
		// A public assignment takes precedence over a private skill the editor
		// cannot see, so the result cannot disclose the private skill's name.
		for (const clash of clashes) {
			yield* query((db) =>
				db
					.delete(botSkill)
					.where(and(eq(botSkill.botId, clash.botId), eq(botSkill.skillId, clash.skillId))),
			);
		}
	});

export const detachPrivateSkillsFromPublicBot = (botId: string) =>
	Effect.gen(function* () {
		yield* Transaction;
		yield* query((db) =>
			db.delete(botSkill).where(
				and(
					eq(botSkill.botId, botId),
					inArray(
						botSkill.skillId,
						db
							.select({ id: skill.id })
							.from(skill)
							.where(not(eq(skill.visibility, "public"))),
					),
				),
			),
		);
	});
