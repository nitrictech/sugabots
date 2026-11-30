import { ProjectArchived } from "@sugabots/contracts/errors/projects";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import { query, Transaction } from "../../database/database.ts";
import { placedChat, project, workspace } from "../../database/schema.ts";

/** lockWorkspaceForShare holds the workspace row until the transaction ends. */
export const lockWorkspaceForShare = (workspaceId: string) =>
	Effect.gen(function* () {
		yield* Transaction;
		const [row] = yield* query((db) =>
			db
				.select({ deleting: workspace.deleting })
				.from(workspace)
				.where(eq(workspace.id, workspaceId))
				.for("share"),
		);
		return row;
	});

/** lockChatWorkspaceForShare holds the workspace row of `chatId` until the transaction ends. */
export const lockChatWorkspaceForShare = (chatId: string) =>
	Effect.gen(function* () {
		const [place] = yield* query((db) =>
			db
				.select({ workspaceId: placedChat.workspaceId })
				.from(placedChat)
				.where(eq(placedChat.id, chatId)),
		);
		return place ? yield* lockWorkspaceForShare(place.workspaceId) : undefined;
	});

/** lockProjectArchiveStatus reads the project's archive status under the workspace lock. */
export const lockProjectArchiveStatus = (workspaceId: string, projectId: string) =>
	Effect.gen(function* () {
		yield* lockWorkspaceForShare(workspaceId);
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
		if (yield* lockProjectArchiveStatus(workspaceId, projectId))
			return yield* new ProjectArchived();
	});
