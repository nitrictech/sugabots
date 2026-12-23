import { movePinBefore, type WorkspacePin } from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query, Transaction } from "../database/database.ts";
import { membership, pinnedBot, projectMember } from "../database/schema.ts";

/**
 * Project and bot pins share one order. Serialize changes on the member's row
 * so two devices appending at once cannot claim the same position. A departure
 * holds the same lock, so it also excludes pins for a member who is leaving.
 */
export const lockMemberPins = Effect.fn("lockMemberPins")(function* (
	workspaceId: string,
	memberId: string,
) {
	yield* Transaction;
	const [member] = yield* query((db) =>
		db
			.select({ id: membership.id })
			.from(membership)
			.where(
				and(
					eq(membership.workspaceId, workspaceId),
					eq(membership.userId, memberId),
					eq(membership.leaving, false),
				),
			)
			.for("no key update"),
	);
	if (!member) return yield* new ResourceHidden({ resource: "workspace" });

	const projects = and(
		eq(projectMember.workspaceId, workspaceId),
		eq(projectMember.memberId, memberId),
	);
	const bots = and(eq(pinnedBot.workspaceId, workspaceId), eq(pinnedBot.memberId, memberId));
	const next = sql<number>`greatest(-1,
		(select max(${projectMember.pinPosition}) from ${projectMember} where ${projects}),
		(select max(${pinnedBot.pinPosition}) from ${pinnedBot} where ${bots})
	) + 1`;

	return {
		setProject: (projectId: string, pinned: boolean) =>
			Effect.gen(function* () {
				const [updated] = yield* query((db) =>
					db
						.update(projectMember)
						.set({
							pinPosition: pinned ? sql`coalesce(${projectMember.pinPosition}, ${next})` : null,
						})
						.where(and(projects, eq(projectMember.projectId, projectId)))
						.returning({ id: projectMember.id }),
				);
				if (!updated) return yield* new ResourceHidden({ resource: "project" });
			}),
		setBot: (botId: string, pinned: boolean) =>
			query((db) =>
				pinned
					? db
							.insert(pinnedBot)
							.values({ workspaceId, memberId, botId, pinPosition: next })
							.onConflictDoNothing()
					: db.delete(pinnedBot).where(and(bots, eq(pinnedBot.botId, botId))),
			).pipe(Effect.asVoid),
		move: (pin: WorkspacePin, before: WorkspacePin | null) =>
			Effect.gen(function* () {
				const rows = yield* query((db) =>
					db
						.select({
							kind: sql<WorkspacePin["kind"]>`'project'`.as("kind"),
							id: projectMember.projectId,
							position: sql<number>`${projectMember.pinPosition}`.as("position"),
						})
						.from(projectMember)
						.where(and(projects, isNotNull(projectMember.pinPosition)))
						.unionAll(
							db
								.select({
									kind: sql<WorkspacePin["kind"]>`'bot'`.as("kind"),
									id: pinnedBot.botId,
									position: pinnedBot.pinPosition,
								})
								.from(pinnedBot)
								.where(bots),
						),
				);
				const pins = rows.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
				if (!movePinBefore(pins, pin, before, (item) => item)) return false;

				const changes = (kind: WorkspacePin["kind"]) =>
					pins.flatMap((item, position) =>
						item.kind === kind && item.position !== position
							? [sql`(${item.id}::uuid, ${position}::int)`]
							: [],
					);
				const projectChanges = changes("project");
				const botChanges = changes("bot");
				if (projectChanges.length) {
					yield* query((db) =>
						db
							.update(projectMember)
							.set({ pinPosition: sql`moved.position` })
							.from(sql`(values ${sql.join(projectChanges, sql`, `)}) as moved(id, position)`)
							.where(
								and(
									projects,
									isNotNull(projectMember.pinPosition),
									eq(projectMember.projectId, sql`moved.id`),
								),
							),
					);
				}
				if (botChanges.length) {
					yield* query((db) =>
						db
							.update(pinnedBot)
							.set({ pinPosition: sql`moved.position` })
							.from(sql`(values ${sql.join(botChanges, sql`, `)}) as moved(id, position)`)
							.where(and(bots, eq(pinnedBot.botId, sql`moved.id`))),
					);
				}
				return true;
			}),
	};
});
