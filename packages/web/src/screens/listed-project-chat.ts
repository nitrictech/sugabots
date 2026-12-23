import type { Project } from "@sugabots/contracts";
import { useProjectChats } from "@/lib/chats.ts";
import type { ProjectChatToChange } from "./ProjectChatMenu.tsx";

/**
 * Use the listed name when available. Only a listed project chat can be
 * renamed or deleted, so a run or feed never gets these actions.
 */
export function useListedProjectChat(
	project: Project | null,
	chatId: string,
	title: string | undefined,
): { name: string; toChange: ProjectChatToChange | undefined } {
	const chats = useProjectChats(project?.id).data?.chats;
	const listed = chats?.find((chat) => chat.chat.id === chatId)?.chat;
	const name = listed?.title ?? title ?? "";
	const toChange = listed && project?.permissions.rename ? { project, chatId, name } : undefined;
	return { name, toChange };
}
