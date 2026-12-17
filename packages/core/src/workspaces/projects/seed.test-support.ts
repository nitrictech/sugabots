import { Effect } from "effect";
import type { Executor } from "../../database/database.ts";
import { bot, project, projectBot, projectMember } from "../../database/schema.ts";

/** Seed a project with its default bot on the list. Make a Shared bot if none is supplied. */
type ProjectSeed = Omit<typeof project.$inferInsert, "leadBotId" | "defaultOfBotId"> & {
	leadBotId?: string;
	managers?: readonly string[];
	members?: readonly string[];
	bots?: readonly string[];
};

export const seedProject = (
	db: Executor,
	{ leadBotId, managers = [], members = [], bots = [], ...values }: ProjectSeed,
) =>
	Effect.gen(function* () {
		const defaultBot = leadBotId ?? (yield* makeDefaultBot(db, values));
		const [made] = yield* db
			.insert(project)
			.values({ ...values, leadBotId: defaultBot })
			.returning();
		if (!made) return yield* Effect.die(new Error("The project was not inserted"));
		const target = { workspaceId: made.workspaceId, projectId: made.id };
		const roster = [
			...managers.map((memberId) => ({ ...target, memberId, role: "manager" as const })),
			...members.map((memberId) => ({ ...target, memberId })),
		];
		if (roster.length) yield* db.insert(projectMember).values(roster);
		yield* db
			.insert(projectBot)
			.values([defaultBot, ...bots].map((botId) => ({ ...target, botId })))
			.onConflictDoNothing();
		return { ...made, leadBotId: defaultBot };
	});

/** The project slug keeps the bot handle unique within the workspace. */
const makeDefaultBot = (db: Executor, { workspaceId, slug, createdById }: ProjectSeed) =>
	Effect.gen(function* () {
		const [made] = yield* db
			.insert(bot)
			.values({
				workspaceId,
				name: `Bot for ${slug}`,
				handle: `bot-for-${slug}`,
				color: "sky",
				eyes: "pill",
				createdById,
			})
			.returning({ id: bot.id });
		if (!made) return yield* Effect.die(new Error("The default bot was not inserted"));
		return made.id;
	});
