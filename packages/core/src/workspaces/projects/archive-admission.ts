import { ProjectArchived } from "@sugabots/contracts/errors/projects";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { query, Transaction } from "../../database/database.ts";
import { project, workspace } from "../../database/schema.ts";

/** Shares the workspace lock so archiving and admitting work cannot pass each other. */
export const projectIsArchived = (workspaceId: string, projectId: string) =>
	Effect.gen(function* () {
		yield* Transaction;
		yield* query((db) =>
			db
				.select({ id: workspace.id })
				.from(workspace)
				.where(eq(workspace.id, workspaceId))
				.for("share"),
		);
		const [row] = yield* query((db) =>
			db
				.select({ archivedAt: project.archivedAt })
				.from(project)
				.where(and(eq(project.workspaceId, workspaceId), eq(project.id, projectId))),
		);
		return row?.archivedAt != null;
	});

export const requireUnarchivedProject = (workspaceId: string, projectId: string) =>
	Effect.gen(function* () {
		if (yield* projectIsArchived(workspaceId, projectId)) return yield* new ProjectArchived();
	});
