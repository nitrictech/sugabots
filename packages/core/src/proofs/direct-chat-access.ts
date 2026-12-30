import { ApprovalRefused } from "@sugabots/contracts/errors/proofs";
import { and, asc, eq, isNull } from "drizzle-orm";
import { Effect } from "effect";
import { reachesProjectFor } from "../authorization/access.ts";
import { query } from "../database/database.ts";
import { bot, project, workspace } from "../database/schema.ts";
import type { BotForAsker } from "../principal.ts";
import { automationAccess, currentAccess } from "../workspaces/projects/direct-chat-access.ts";
import type { ApprovalRule } from "./approved.ts";
import { admittedProjectReach } from "./facts.ts";

/** A single project, a search across projects, or an explicit request for personal activity. */
export type ProjectSelection = { projectId: string } | "all" | "activity" | "directory";

function readHome(acting: BotForAsker) {
	const run = acting.bounds.kind === "privateRun" ? acting.bounds : undefined;
	return query((db) =>
		db
			.select({
				saved: run ? automationAccess(run.automation) : project.directChatAccess,
				revision: bot.accessRevision,
				workspaceSlug: workspace.slug,
				member: project.personalMemberId,
			})
			.from(project)
			.innerJoin(bot, eq(bot.id, project.defaultOfBotId))
			.innerJoin(workspace, eq(workspace.id, project.workspaceId))
			.where(
				and(
					eq(project.id, acting.bounds.project),
					run ? eq(project.personalMemberId, acting.asker) : undefined,
					eq(bot.id, acting.bot),
					eq(bot.deleted, false),
					reachesProjectFor(project.id, acting.asker),
				),
			),
	);
}

/** Only the owner's direct chats with this bot share web page permissions. */
export const webPageAccessFor = (acting: BotForAsker) =>
	Effect.gen(function* () {
		if (acting.bounds.kind !== "member") return undefined;
		const [home] = yield* readHome(acting);
		if (home?.member !== acting.asker) return undefined;
		if (acting.admission && home.revision !== (acting.admission.botRevision ?? 0))
			return yield* new ApprovalRefused();
		const { webPages } = currentAccess(home.saved, home.revision, "ask").settings;
		return {
			ask: webPages !== "all" && !webPages?.includes(acting.chat),
			targets: { webPageBotRevision: String(home.revision) },
		};
	});

/**
 * Decide before searching. A broad search skips denied projects, but a
 * request for one of them fails. The same ids limit the query and bind a
 * one-time decision, so a resumed call cannot silently cover a new project.
 */
export const directChatAccessFor = (
	acting: BotForAsker,
	rule: ApprovalRule,
	requestedIds?: string | null,
) =>
	Effect.gen(function* () {
		const { selection, operation } = rule;
		if (selection === undefined) return yield* new ApprovalRefused();
		if (selection === "directory") return undefined;
		const home = acting.bounds.project;
		const run = acting.bounds.kind === "privateRun" ? acting.bounds : undefined;
		const target = typeof selection === "object" ? selection.projectId : undefined;
		if (target === home) return undefined;
		// A file edit sees the current version, including matches for the text being changed.
		const actions: readonly ("read" | "change")[] =
			operation === "files.edit" || operation === "files.write"
				? ["read", "change"]
				: [rule.changes ? "change" : "read"];
		const joining = operation === "projects.join";
		const [row] = yield* readHome(acting);
		if (!row) return yield* new ApprovalRefused();
		const { settings, botChanged } = currentAccess(row.saved, row.revision, run ? "deny" : "ask");
		const candidates = yield* query((db) =>
			db
				.select({ id: project.id, name: project.name, slug: project.slug })
				.from(project)
				.where(
					and(
						eq(project.workspaceId, acting.workspace),
						isNull(project.defaultOfBotId),
						target ? eq(project.id, target) : undefined,
						// checkProjectJoin has already proved the member can join this specific project.
						joining && target ? undefined : reachesProjectFor(project.id, acting.asker),
					),
				)
				.orderBy(asc(project.id)),
		);
		const choices = (id: string) =>
			actions.map((action) => settings.projects[id]?.[action] ?? settings.default);
		// A decision has no admission. Limit it to the projects the member was shown.
		const requested = requestedIds == null ? undefined : new Set(requestedIds.split(","));
		const available = candidates.filter(
			({ id }) =>
				(!requested || requested.has(id)) &&
				(joining || !acting.admission || admittedProjectReach(acting, id) === "reaches") &&
				!choices(id).includes("deny"),
		);
		if (target && !available.length) {
			return yield* new ApprovalRefused(candidates.length ? { reason: "projectAccessDenied" } : {});
		}
		const ids = available.map(({ id }) => id);
		// A search limited to the run's own project needs no grant. A pending request
		// for other projects must still match what the member was asked to approve.
		if (run && !ids.length) {
			if (requested) return yield* new ApprovalRefused();
			return undefined;
		}
		if (acting.admission && row.revision !== (acting.admission.botRevision ?? 0))
			return yield* new ApprovalRefused();
		const alwaysAsks = selection === "activity" || rule.approval.kind === "always";
		return {
			ask: alwaysAsks || ids.some((id) => choices(id).includes("ask")),
			// Permission to search a project cannot waive a separate check for private history.
			projectIds: target || run?.askBeforeSearchingHome ? ids : [home, ...ids],
			actions,
			workspaceSlug: row.workspaceSlug,
			projectSlugs: new Map(available.map(({ id, slug }) => [id, slug])),
			bot: acting.bot,
			targets: {
				botRevision: String(settings.botRevision),
				...(botChanged && { directBotChanged: "true" }),
				...(!run && !alwaysAsks && { followsDirectChatSettings: "true" }),
				directProjectIds: ids.join(","),
				directProjectNames: available.map(({ name }) => name).join(", "),
			},
		};
	});

export type DirectAccess = Effect.Success<ReturnType<typeof directChatAccessFor>>;
