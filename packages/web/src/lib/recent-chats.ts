import type { ListedChat, PlacedChat } from "@sugabots/contracts";
import { useQueries } from "@tanstack/react-query";
import { Schema } from "effect";
import { useEffect } from "react";
import { readStoredJson, writeStored } from "@/lib/browser-storage.ts";
import { projectChatsQuery } from "@/lib/chats.ts";
import { type ResourceOwner, resourcePermissions } from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";

/** More than search shows, so leaving out the open chat, or one no longer reached, still fills it. */
const MAX_KEPT = 10;

const recentChatSchema = Schema.Struct({
	chatId: Schema.String,
	projectId: Schema.String,
});

/** Remember only IDs. Home and Search get titles from chats the member can still reach. */
export type RecentChat = typeof recentChatSchema.Type;

/**
 * The chats one member last opened in a workspace, newest first, kept in this
 * browser's localStorage the way recent emoji are. Without storage, or with
 * what it holds unreadable, there are none.
 */
export function readRecentChats(memberId: string, workspaceId: string): readonly RecentChat[] {
	return readStoredJson(recentChatsKey(memberId, workspaceId), Schema.Array(recentChatSchema), []);
}

/**
 * A chat can disappear or lose its audience between visits. Keep the order of visits,
 * but show an entry only while the member's current list includes it. Bound the number
 * of project histories read by the number of rows the screen can show.
 */
export function useListedRecentChats(
	workspaceId: string | undefined,
	recent: readonly RecentChat[],
	ownerOf: (projectId: string) => ResourceOwner | undefined,
	limit: number,
) {
	const reachable = recent.flatMap(({ chatId, projectId }) => {
		const owner = ownerOf(projectId);
		return owner && resourcePermissions(owner).readHistory ? [{ chatId, projectId, owner }] : [];
	});
	const projects = [...new Set(reachable.map(({ projectId }) => projectId))].slice(0, limit);
	const lists = useQueries({
		queries: projects.map((projectId) => projectChatsQuery(workspaceId, projectId)),
	});
	const unavailable = lists.filter(
		(list) => list.isLoadingError || (list.isPending && list.isPaused),
	);
	const missing = new Set<string>();
	const rows: { owner: ResourceOwner; listed: ListedChat }[] = [];
	const pending: string[] = [];
	for (const { owner, chatId, projectId } of reachable) {
		const list = lists[projects.indexOf(projectId)];
		if (!list || unavailable.includes(list)) continue;
		const listed = list.data?.chats.find(({ chat }) => chat.id === chatId);
		// A cached list may predate the visit. Once checked, a missing chat needs no space.
		if (!listed && !list.isPending && (!list.isFetching || list.isFetchedAfterMount)) {
			if (list.isFetchedAfterMount && !list.isStale) missing.add(chatId);
			continue;
		}
		// Earlier visits can disappear. Only make a link clickable once its position is known.
		if (listed && !pending.length) rows.push({ owner, listed });
		else pending.push(chatId);
		if (rows.length + pending.length === limit) break;
	}

	const memberId = useSession().user?.id;
	useEffect(() => {
		if (!memberId || !workspaceId || !missing.size) return;
		// Read again to keep any visits recorded in another tab.
		const saved = readRecentChats(memberId, workspaceId);
		const remaining = saved.filter(({ chatId }) => !missing.has(chatId));
		if (remaining.length < saved.length) {
			writeStored(recentChatsKey(memberId, workspaceId), JSON.stringify(remaining));
		}
	}, [memberId, workspaceId, missing]);

	return {
		rows,
		pending,
		retry:
			unavailable.length && rows.length + pending.length < limit
				? () => {
						for (const list of unavailable) void list.refetch();
					}
				: undefined,
	};
}

/**
 * Keeps `chat`, while it is shown, as the chat `memberId` opened last in its
 * workspace, when it is one of a project's chats.
 */
export function useRememberOpenedChat(
	memberId: string,
	chat: Pick<PlacedChat, "id" | "kind" | "workspaceId" | "projectId"> | undefined,
): void {
	useEffect(() => {
		if (chat?.kind !== "project_chat" || chat.projectId === null) return;
		const opened: RecentChat = { chatId: chat.id, projectId: chat.projectId };
		const earlier = readRecentChats(memberId, chat.workspaceId).filter(
			(recent) => recent.chatId !== chat.id,
		);
		writeStored(
			recentChatsKey(memberId, chat.workspaceId),
			JSON.stringify([opened, ...earlier].slice(0, MAX_KEPT)),
		);
	}, [memberId, chat]);
}

/** Where one member's recent chats in one workspace are kept, apart from anyone else's. */
function recentChatsKey(memberId: string, workspaceId: string): string {
	return `sugabots-recent-chats:${memberId}:${workspaceId}`;
}
