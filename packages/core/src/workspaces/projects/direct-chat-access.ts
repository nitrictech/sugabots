import type { DirectChatAccess, ProjectAccessChoice } from "@sugabots/contracts";
import { DirectChatAccessChanged } from "@sugabots/contracts/errors/projects";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { and, eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { query, Transaction } from "../../database/database.ts";
import { automation, bot, project } from "../../database/schema.ts";
import type { ReachesProject } from "../../proofs/reaches-project.ts";
import type { ReachesProjectAutomation } from "../../proofs/reaches-project-automation.ts";
import type { SignedInUser } from "../../proofs/signed-in-user.ts";
import type { HoldsWorkspaceLock } from "../../proofs/workspace-lock.ts";

/** A change by another Manager must never lift a Deny or silently reuse an Allow. */
export function currentAccess(
	saved: DirectChatAccess | null,
	botRevision: number,
	initial: "ask" | "deny",
) {
	const settings: DirectChatAccess = saved ?? {
		botRevision,
		version: 0,
		default: initial,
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

/** Always read the automation's own choices, even when it has none. */
export const automationAccess = (id: string) =>
	sql<DirectChatAccess | null>`(select ${automation.projectAccess} from ${automation}
		where ${automation.id} = ${id}::uuid and ${automation.projectId} = ${project.id}
			and ${automation.deletedAt} is null)`;

type Subject<P, J, A> = ReachesProject<P, J> | ReachesProjectAutomation<P, J, A>;

export const readPrivateAccess = <P, J, A>(
	user: SignedInUser<P>,
	reach: Subject<NoInfer<P>, J, A>,
) =>
	Effect.gen(function* () {
		const saved =
			"automation" in reach ? automationAccess(reach.automation.value) : project.directChatAccess;
		const [row] = yield* query((db) =>
			db
				.select({ saved, revision: bot.accessRevision })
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
		return currentAccess(row.saved, row.revision, "automation" in reach ? "deny" : "ask");
	});

/** An approval edits the latest settings under the lock. A settings form supplies its own version. */
type AccessEdit<Settings> = Settings | ((current: DirectChatAccess) => Settings);

export const nextPrivateAccess = <P, W, J, A, Settings extends DirectChatAccess>(
	_lock: HoldsWorkspaceLock<P, W>,
	user: SignedInUser<NoInfer<P>>,
	reach: Subject<NoInfer<P>, J, A>,
	edit: AccessEdit<Settings>,
) =>
	Effect.gen(function* () {
		yield* Transaction;
		const current = yield* readPrivateAccess(user, reach);
		const settings = typeof edit === "function" ? edit(current.settings) : edit;
		if (
			settings.botRevision !== current.settings.botRevision ||
			settings.version !== current.settings.version
		)
			return yield* new DirectChatAccessChanged();
		return { ...settings, version: settings.version + 1 };
	});

export const saveDirectChatAccess = <P, W, J>(
	lock: HoldsWorkspaceLock<P, W>,
	user: SignedInUser<NoInfer<P>>,
	reach: ReachesProject<NoInfer<P>, J>,
	settings: AccessEdit<DirectChatAccess>,
) =>
	Effect.gen(function* () {
		const next = yield* nextPrivateAccess(lock, user, reach, settings);
		yield* query((db) =>
			db.update(project).set({ directChatAccess: next }).where(eq(project.id, reach.project.value)),
		);
	});
