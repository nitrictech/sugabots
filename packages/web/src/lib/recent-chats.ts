import type { PlacedChat } from "@sugabots/contracts";
import { Option, Schema } from "effect";
import { useEffect } from "react";

/** More than search shows, so leaving out the open chat, or one no longer reached, still fills it. */
const MAX_KEPT = 10;

const recentChatSchema = Schema.Struct({
	chatId: Schema.String,
	projectId: Schema.String,
	title: Schema.String,
});

/** A chat a member opened on its own page, as search offers it again. */
export type RecentChat = typeof recentChatSchema.Type;

const decodeRecentChats = Schema.decodeUnknownOption(Schema.Array(recentChatSchema));

/**
 * The chats one member last opened in a workspace, newest first, kept in this
 * browser's localStorage the way recent emoji are. Without storage, or with
 * what it holds unreadable, there are none.
 */
export function readRecentChats(memberId: string, workspaceId: string): readonly RecentChat[] {
	try {
		const stored: unknown = JSON.parse(
			localStorage.getItem(recentChatsKey(memberId, workspaceId)) ?? "[]",
		);
		return Option.getOrElse(decodeRecentChats(stored), () => []);
	} catch {
		return [];
	}
}

/**
 * Keeps `chat`, while it is shown, as the chat `memberId` opened last in its
 * workspace, when it is one of a project's chats.
 */
export function useRememberOpenedChat(
	memberId: string,
	chat: Pick<PlacedChat, "id" | "kind" | "workspaceId" | "projectId" | "title"> | undefined,
): void {
	useEffect(() => {
		if (chat?.kind !== "project_chat" || chat.projectId === null) return;
		const opened: RecentChat = { chatId: chat.id, projectId: chat.projectId, title: chat.title };
		const earlier = readRecentChats(memberId, chat.workspaceId).filter(
			(recent) => recent.chatId !== chat.id,
		);
		try {
			localStorage.setItem(
				recentChatsKey(memberId, chat.workspaceId),
				JSON.stringify([opened, ...earlier].slice(0, MAX_KEPT)),
			);
		} catch {
			// Storage can be off. Search then has no recent chats to offer.
		}
	}, [memberId, chat]);
}

/** Where one member's recent chats in one workspace are kept, apart from anyone else's. */
function recentChatsKey(memberId: string, workspaceId: string): string {
	return `sugabots-recent-chats:${memberId}:${workspaceId}`;
}
