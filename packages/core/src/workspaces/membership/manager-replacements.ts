import { canBeManager, type ManagerReplacement } from "@sugabots/contracts";
import { InvalidManagerReplacements } from "@sugabots/contracts/errors/workspace";
import { and, eq, ne } from "drizzle-orm";
import { Effect } from "effect";
import { query, Transaction } from "../../database/database.ts";
import type { PendingEvent } from "../../database/events/outbox.ts";
import { membership } from "../../database/schema.ts";
import { among } from "../../database/sql.ts";
import type { CanRemoveMember } from "../../proofs/membership-changes.ts";
import { reachChanged } from "../../streams/reach-changes.ts";
import { BotStore } from "../bots/bot-store.ts";
import { botChanged } from "../bots/bots.ts";
import { ProjectStore } from "../projects/project-store.ts";

export const requiredReplacements = <P, W, U>(removal: CanRemoveMember<P, W, U>) =>
	Effect.gen(function* () {
		yield* Transaction;
		const workspaceId = removal.workspace.value;
		const memberId = removal.member.value;
		const projects = yield* ProjectStore.projectsNeedingManager(workspaceId, memberId);
		const bots = yield* BotStore.botsNeedingManager(workspaceId, memberId);
		return [
			...projects.map((row) => ({ kind: "project" as const, ...row })),
			...bots.map((row) => ({ kind: "bot" as const, ...row })),
		];
	});

// The preview may be stale. Only assign resources still losing their last Manager,
// under the same workspace lock and transaction that remove the departing member.
export const assignReplacements = <P, W, U>(
	removal: CanRemoveMember<P, W, U>,
	replacements: readonly ManagerReplacement[],
) =>
	Effect.gen(function* () {
		const required = yield* requiredReplacements(removal);
		if (required.length !== replacements.length) return yield* new InvalidManagerReplacements();
		const choices = new Map(
			replacements.map(({ kind, id, successorMembershipId }) => [
				`${kind}:${id}`,
				successorMembershipId,
			]),
		);
		const workspaceId = removal.workspace.value;
		const candidates = yield* query((db) =>
			db
				.select({ id: membership.id, memberId: membership.userId, role: membership.role })
				.from(membership)
				.where(
					and(
						eq(membership.workspaceId, workspaceId),
						eq(membership.leaving, false),
						ne(membership.userId, removal.member.value),
						among(membership.id, [...new Set(choices.values())]),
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
			if (!memberId) return yield* new InvalidManagerReplacements();
			const change = { workspaceId, memberId, actorId: removal.actorId };
			if (kind === "project") {
				yield* ProjectStore.appointManager({ ...change, projectId: id });
				events.push(reachChanged(workspaceId, { kind, projectId: id }));
			} else {
				yield* BotStore.addManager({ ...change, botId: id }).pipe(
					Effect.mapError(() => new InvalidManagerReplacements()),
				);
				events.push(botChanged(workspaceId, id));
			}
		}
		return events;
	});
