import { Effect } from "effect";
import type { DirectAccess } from "../../proofs/direct-chat-access.ts";
import { ServerSettings } from "../../server-settings/server-settings.ts";
import {
	automationsPagePath,
	chatPath,
	filePath,
	linkedBotAddress,
} from "../../server-settings/web-app-paths.ts";

/** Ordinary app links check the viewer's access again when opened. */
export const sourceLinks = (access: DirectAccess) =>
	Effect.gen(function* () {
		if (!access) return;
		const { webAppUrl } = yield* ServerSettings.Service;
		const { workspaceSlug } = access;
		const place = (id: string) => {
			const projectSlug = access.projectSlugs.get(id);
			return projectSlug
				? { workspaceSlug, projectSlug }
				: { workspaceSlug, botAddress: linkedBotAddress(access.bot) };
		};
		return {
			chat: (chatId: string, message?: string) =>
				webAppUrl +
				chatPath({ workspaceSlug, projectSlug: null }, chatId, message ? { message } : undefined),
			file: (projectId: string, fileId: string) => webAppUrl + filePath(place(projectId), fileId),
			automation: (projectId: string, id: string) =>
				webAppUrl + automationsPagePath(place(projectId), id),
		};
	});
