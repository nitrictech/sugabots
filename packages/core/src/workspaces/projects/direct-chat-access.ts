import type { DirectChatAccess, ProjectAccessChoice } from "@sugabots/contracts";
import { DirectChatAccessChanged } from "@sugabots/contracts/errors/projects";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { query, Transaction } from "../../database/database.ts";
import { bot, project } from "../../database/schema.ts";
import type { ReachesProject } from "../../proofs/reaches-project.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";

/** A change by another Manager must never lift a Deny or silently reuse an Allow. */
export function currentAccess(saved: DirectChatAccess | null, botRevision: number) {
	const settings: DirectChatAccess = saved ?? {
		botRevision,
		version: 0,
		default: "ask",
		projects: {},
	};
	if (settings.botRevision === botRevision) return { settings, botChanged: false };
	const renew = (choice: ProjectAccessChoice) => (choice === "allow" ? "ask" : choice);
	return {
		botChanged: true,
		settings: {
			botRevision,
			version: settings.version,
			default: renew(settings.default),
			projects: Object.fromEntries(
				Object.entries(settings.projects).map(([id, choices]) => [
					id,
					{
						read: choices.read && renew(choices.read),
						change: choices.change && renew(choices.change),
					},
				]),
			),
		},
	};
}

export const readDirectChatAccess = <P, J>(
	user: SignedInUser<P>,
	reach: ReachesProject<NoInfer<P>, J>,
) =>
	Effect.gen(function* () {
		const [row] = yield* query((db) =>
			db
				.select({ saved: project.directChatAccess, revision: bot.accessRevision })
				.from(project)
				.innerJoin(bot, eq(bot.id, project.defaultOfBotId))
				.where(
					and(
						eq(project.id, reach.project.value),
						eq(project.personalMemberId, user.userId),
						eq(bot.deleted, false),
					),
				),
		);
		if (!row) return yield* new ResourceHidden({ resource: "project" });
		return currentAccess(row.saved, row.revision);
	});

export const saveDirectChatAccess = <P, W, J>(
	_lock: HoldsWorkspaceLock<P, W>,
	user: SignedInUser<NoInfer<P>>,
	reach: ReachesProject<NoInfer<P>, J>,
	settings: DirectChatAccess,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		const current = yield* readDirectChatAccess(user, reach);
		if (
			settings.botRevision !== current.settings.botRevision ||
			settings.version !== current.settings.version
		)
			return yield* new DirectChatAccessChanged();
		yield* query((db) =>
			db
				.update(project)
				.set({ directChatAccess: { ...settings, version: settings.version + 1 } })
				.where(eq(project.id, reach.project.value)),
		);
	});
