import type { Bot, FileAuthor, ListedChat, PlacedChat, WrittenFile } from "@sugabots/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useFileChatDraft } from "@/lib/chat-draft.ts";
import { chatQuery } from "@/lib/chat-query.ts";
import { useProjectChats } from "@/lib/chats.ts";
import { fileKey } from "@/lib/files.ts";
import {
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useLeadBot,
} from "@/lib/resource-owner.tsx";
import type { FileChatPoint } from "./file-requests.ts";
import type { Typer } from "./TypingIndicator.tsx";

type BotIdentity = Pick<Bot, "id" | "name" | "color" | "eyes" | "shape">;

/** The bot answering edits, and where the editor sends them. */
export type AskedBot = BotIdentity & {
	/** Shown in the message when addressing the file's creator. Routing uses the bot ID. */
	handle: string | undefined;
	chatId: string | null;
	chats?: readonly ListedChat[];
	projectName?: string;
	onPosted?: (chatId: string) => void;
	/** Whether the chat is on screen, where it says how requests are going; the page says so while it is not. */
	chatOpen?: boolean;
	/**
	 * The bots writing a reply in the chat, which the page says while the chat
	 * is not on screen. Members typing there are left to the chat: on the page,
	 * a member said to be typing would read as typing in the file.
	 */
	botsTyping?: readonly Typer[];
};

/**
 * Who a member's edit request goes to, for a file made in the chat
 * `chatId`, and where it is posted: in that chat, a run's among them, where
 * the bot answering has the run's own work to go on. The bot that made the file is
 * mentioned while it is one of the project's bots. Otherwise nobody is, and
 * the project's lead bot answers, as the floor has it. `undefined` until the
 * chat is read, or with no bot to answer.
 */
export function useAskedBot({
	chatId,
	madeBy,
	leadBot,
}: {
	chatId: string | undefined;
	madeBy: FileAuthor;
	leadBot: BotIdentity | undefined;
}): (AskedBot & { rootChatId: string }) | undefined {
	const { data } = useQuery(chatQuery(chatId));
	// A system bot's chat, which belongs to no project's chats, takes no requests.
	if (!data || data.chat.rootChatId === null) return undefined;
	const postedIn = { chatId: data.chat.id, rootChatId: data.chat.rootChatId };
	const maker =
		madeBy && "botId" in madeBy && data.projectBots.find((bot) => bot.id === madeBy.botId);
	if (maker) return { ...maker, ...postedIn };
	return leadBot && { ...leadBot, handle: undefined, ...postedIn };
}

export type FileChatFile = Pick<
	WrittenFile,
	"id" | "title" | "kind" | "chatId" | "createdBy" | "lastEditChatId"
>;

/** What was typed in a file's chat while it stood in for the chat beside the file. */
export interface ReturnedDraft {
	text: string;
	files: readonly File[];
}

export interface FileChatPlace {
	file: FileChatFile;
	owner: ResourceOwner;
	memberId: string;
	besideChat?: PlacedChat;
	/** Puts what was typed in the file's chat in its place back in `besideChat`'s own composer. */
	returnDraft?: (draft: ReturnedDraft) => void;
	chatPoint?: FileChatPoint;
}

/**
 * How far the member has got into the file's editor: `opening` while it
 * joins, `view` or `edit` once it has, as the API allows, and `closed` when it
 * can't be joined, and the file is read instead.
 */
export type FileEditorAccess = "opening" | "view" | "edit" | "closed";

export function useFileChat({
	file,
	owner,
	memberId,
	besideChat,
	returnDraft,
	chatPoint,
}: FileChatPlace) {
	const projectId = resourceProjectId(owner);
	const besideChatId = besideChat?.projectId === projectId ? besideChat.id : undefined;
	const leadBot = useLeadBot(owner);
	const origin = useAskedBot({ chatId: file.chatId ?? undefined, madeBy: file.createdBy, leadBot });
	const projectChats = useProjectChats(file.chatId === null ? projectId : undefined);
	const chats = projectChats.data?.chats;
	// A run's chat is absent from the project's list. It stays the default until the member picks another.
	const lastEditChatResolved = chats?.some(
		({ chat }) => chat.id === file.lastEditChatId && chat.resolvedAt !== null,
	);
	const fileDraft = useFileChatDraft(
		memberId,
		file.id,
		file.chatId ?? besideChatId ?? (lastEditChatResolved ? null : file.lastEditChatId) ?? null,
	);
	const [compactChatOpen, setCompactChatOpen] = useState(false);
	const [pointShown, setPointShown] = useState<string>();
	const [pointReached, setPointReached] = useState<string>();
	if (chatPoint && chatPoint.messageId !== pointShown) {
		setPointShown(chatPoint.messageId);
		if (file.chatId === null && fileDraft.chatId !== chatPoint.chatId)
			fileDraft.chooseChat(chatPoint.chatId);
		setCompactChatOpen(false);
	}
	const queries = useQueryClient();
	function posted(id: string) {
		if (file.chatId === null) {
			queries.setQueryData<WrittenFile>(
				fileKey(file.id),
				(cached) => cached && { ...cached, lastEditChatId: id },
			);
			void projectChats.refetch();
		}
		void queries.invalidateQueries({ queryKey: ["chat", id] });
	}
	const recipient =
		file.chatId === null
			? leadBot && {
					...leadBot,
					handle: undefined,
					chatId: fileDraft.chatId,
					chats: chats?.filter(({ chat }) => chat.resolvedAt === null),
					projectName: ownerName(owner),
				}
			: origin;
	// The feed a run posts to can open the run's file chat alongside its own.
	const canRequestHere =
		!besideChat ||
		(besideChatId !== undefined &&
			(file.chatId === null ||
				origin?.chatId === besideChatId ||
				origin?.rootChatId === besideChatId));
	const bot = canRequestHere ? recipient : undefined;
	return {
		file,
		owner,
		memberId,
		fileDraft,
		posted,
		returnDraft,
		/**
		 * The file's chat beside its editor, or nothing. While the editor joins,
		 * it is there only in place of the chat beside the file, and whoever may
		 * change the project's files has its composer, until the editor says
		 * what the API allows.
		 */
		panelFor(access: FileEditorAccess) {
			if (!bot || access === "closed") return undefined;
			const readOnly =
				access === "opening" ? !resourcePermissions(owner).editFiles : access === "view";
			if (readOnly && (besideChat || !bot.chatId)) return undefined;
			const replacesBesideChat = besideChatId !== undefined && bot.chatId === besideChatId;
			if (access === "opening" && !replacesBesideChat) return undefined;
			return { bot, replacesBesideChat, readOnly };
		},
		compactChatOpen,
		setCompactChatOpen,
		pointTo:
			chatPoint && chatPoint.chatId === bot?.chatId && chatPoint.messageId !== pointReached
				? chatPoint.messageId
				: undefined,
		onPointReached: setPointReached,
	};
}

export type FileChat = ReturnType<typeof useFileChat>;
