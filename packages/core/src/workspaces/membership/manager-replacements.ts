import { canBeManager, type ManagerReplacement } from "@sugabots/contracts";
import { ManagerReplacementsChanged } from "@sugabots/contracts/errors/workspace";
import { and, asc, eq, inArray, isNull, ne, notExists } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { Effect } from "effect";
import { isSoleProjectManager } from "../../authorization/access.ts";
import { query, Transaction } from "../../database/database.ts";
import type { PendingEvent } from "../../database/events/outbox.ts";
import { bot, botManager, membership, project, projectMember } from "../../database/schema.ts";
import type { CanChangeMembership } from "../../proofs/membership-changes.ts";
import { reachChanged } from "../../streams/reach-changes.ts";
import { BotStore } from "../bots/bot-store.ts";
import { botChanged } from "../bots/bots.ts";
import { ProjectStore } from "../projects/project-store.ts";

export const requiredReplacements = <P, W, U>(removal: CanChangeMembership<P, W, U>) =>
	Effect.gen(function* () {
		yield* Transaction;
		if (removal.change.kind !== "removal") {
			return yield* Effect.die(new Error("A role change cannot transfer management"));
		}
		const workspaceId = removal.workspace.value;
		const memberId = removal.member.value;
		const projects = yield* query((db) =>
			db
				.select({ id: project.id, name: project.name })
				.from(projectMember)
				.innerJoin(project, eq(project.id, projectMember.projectId))
				.where(
					and(
						eq(projectMember.workspaceId, workspaceId),
						eq(projectMember.memberId, memberId),
						isNull(project.defaultOfBotId),
						eq(project.deleting, false),
						isSoleProjectManager(),
					),
				)
				.orderBy(asc(project.name)),
		);
		const other = alias(botManager, "other");
		const bots = yield* query((db) =>
			db
				.select({ id: bot.id, name: bot.name })
				.from(botManager)
				.innerJoin(bot, eq(bot.id, botManager.botId))
				.where(
					and(
						eq(botManager.workspaceId, workspaceId),
						eq(botManager.memberId, memberId),
						eq(bot.visibility, "public"),
						notExists(
							db
								.select({ id: other.memberId })
								.from(other)
								.where(and(eq(other.botId, botManager.botId), ne(other.memberId, memberId))),
						),
					),
				)
				.orderBy(asc(bot.name)),
		);
		return [
			...projects.map((row) => ({ kind: "project" as const, ...row })),
			...bots.map((row) => ({ kind: "bot" as const, ...row })),
		];
	});

// The preview may be stale. Only assign resources still losing their last Manager,
// under the same workspace lock and transaction that remove the departing member.
export const assignReplacements = <P, W, U>(
	removal: CanChangeMembership<P, W, U>,
	replacements: readonly ManagerReplacement[],
) =>
	Effect.gen(function* () {
		const required = yield* requiredReplacements(removal);
		if (required.length !== replacements.length) return yield* new ManagerReplacementsChanged();
		const choices = new Map(
			replacements.map(({ kind, id, successorMembershipId }) => [
				`${kind}:${id}`,
				successorMembershipId,
			]),
		);
		const workspaceId = removal.workspace.value;
		const candidates = yield* query((db) =>
			db
				.select({ id: membership.id, memberId: membership.memberId, role: membership.role })
				.from(membership)
				.where(
					and(
						eq(membership.workspaceId, workspaceId),
						eq(membership.leaving, false),
						ne(membership.memberId, removal.member.value),
						inArray(membership.id, [...choices.values()]),
					),
				),
		);
		const eligible = new Map(
			candidates.filter((row) => canBeManager(row.role)).map((row) => [row.id, row.memberId]),
		);
		const events: PendingEvent[] = [];
		for (const { kind, id } of required) {
			const successor = choices.get(`${kind}:${id}`);
			const memberId = successor && eligible.get(successor);
			if (!memberId) return yield* new ManagerReplacementsChanged();
			const change = { workspaceId, memberId, actorId: removal.actorId };
			if (kind === "project") {
				yield* ProjectStore.appointManager({ ...change, projectId: id });
				events.push(reachChanged(workspaceId, { kind, projectId: id }));
			} else {
				yield* BotStore.addManager({ ...change, botId: id }).pipe(
					Effect.mapError(() => new ManagerReplacementsChanged()),
				);
				events.push(botChanged(workspaceId, id));
			}
		}
		return events;
	});
