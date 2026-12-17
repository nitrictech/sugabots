import { LeadsProjects } from "@sugabots/contracts/errors/projects";
import { DisplayName } from "@sugabots/errors";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query } from "../../database/database.ts";
import { bot, project, projectMember } from "../../database/schema.ts";

export { LeadsProjects } from "@sugabots/contracts/errors/projects";

/**
 * Require a replacement before removing a project's lead bot. Name only
 * projects the caller can see, even when deleting the bot workspace-wide.
 */
export const refuseWhileLeading = Effect.fn("ProjectLeads.refuseWhileLeading")(function* (
	botId: string,
	among: { viewerId: string; projectId?: string },
) {
	const led = yield* query((db) =>
		db
			.select({
				name: project.name,
				botName: bot.name,
				seen: sql<boolean>`(${project.visibility} = 'public' or exists (
					select 1 from ${projectMember}
					where ${projectMember.projectId} = ${project.id}
						and ${projectMember.memberId} = ${among.viewerId}
				))`,
			})
			.from(project)
			.innerJoin(bot, eq(bot.id, project.leadBotId))
			.where(
				and(
					eq(project.leadBotId, botId),
					isNull(project.defaultOfBotId),
					among.projectId === undefined ? undefined : eq(project.id, among.projectId),
				),
			)
			.orderBy(asc(project.name)),
	);
	const [first] = led;
	if (!first) return;
	return yield* new LeadsProjects({
		botName: DisplayName.fromRecord(first.botName),
		projects: led.filter((one) => one.seen).map((one) => DisplayName.fromRecord(one.name)),
		leadsUnseenProjects: led.some((one) => !one.seen),
	});
});
