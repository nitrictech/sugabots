import {
	type Bot,
	botParticipantOf,
	type ListedChat,
	type PlacedChat,
	type WrittenFile,
} from "@sugabots/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useFileChatDraft } from "@/lib/chat-draft.ts";
import { chatQuery } from "@/lib/chat-query.ts";
import { useProjectChats } from "@/lib/chats.ts";
import { fileKey } from "@/lib/files.ts";
import { modelProblem } from "@/lib/owner-pages.ts";
import { ownerName, type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import { isDirectChat, useChatBots } from "./chat-recipients.ts";
import { composerReplies } from "./composer-replies.tsx";
import type { FileChatPoint } from "./file-requests.ts";
import type { Typer } from "./TypingIndicator.tsx";

/** The bot answering edits, and where the editor sends them. */
export type AskedBot = Bot & {
	/** Only the creator is mentioned in the request. Both destinations use the bot ID. */
	isCreator?: boolean;
	chatId: string | null;
	/** What a composer shows for a message to it in that chat, or in a new one while null. */
	repliesIn: (chatId: string | null) => ReturnType<typeof composerReplies>;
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

export type FileChatFile = Pick<
	WrittenFile,
	"id" | "title" | "kind" | "chatId" | "createdBy" | "lastEditChatId"
>;

export interface FileChatPlace {
	file: FileChatFile;
	owner: ResourceOwner;
	memberId: string;
	besideChat?: PlacedChat;
	chatPoint?: FileChatPoint;
}

/**
 * How far the member has got into the file's editor: `opening` while it
 * joins, `view` or `edit` once it has, as the API allows, and `closed` when it
 * can't be joined, and the file is read instead.
 */
export type FileEditorAccess = "opening" | "view" | "edit" | "closed";

export function useFileChat({ file, owner, memberId, besideChat, chatPoint }: FileChatPlace) {
	const projectId = resourceProjectId(owner);
	const besideChatId = besideChat?.projectId === projectId ? besideChat.id : undefined;
	const chatBots = useChatBots(owner);
	const { lead: defaultBot, records } = chatBots;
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
	const destinationId = file.chatId ?? fileDraft.chatId;
	const { data: destination } = useQuery(chatQuery(destinationId ?? undefined));
	const [compactChatOpen, setCompactChatOpen] = useState(false);
	const [pointShown, setPointShown] = useState<string>();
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
	// A report opens from the feed but edits go to the run's own chat.
	const canRequestHere =
		!besideChat ||
		(besideChatId !== undefined &&
			(file.chatId === null ||
				file.chatId === besideChatId ||
				destination?.chat.rootChatId === besideChatId));
	function directChatIn(chatId: string | null) {
		// Any other chat a member can choose is new or from the project's list, which has no automation feeds or runs.
		return isDirectChat(owner, chatId === destinationId ? destination?.chat.kind : undefined);
	}
	function recipient(): Omit<AskedBot, "repliesIn"> | undefined {
		if (!canRequestHere) return;
		if (file.chatId === null) {
			return (
				defaultBot && {
					...defaultBot,
					chatId: fileDraft.chatId,
					chats: chats?.filter(({ chat }) => chat.resolvedAt === null),
					projectName: ownerName(owner),
				}
			);
		}
		if (!destination || destination.chat.rootChatId === null || !records) return;
		const { createdBy, chatId } = file;
		const creator =
			createdBy &&
			"botId" in createdBy &&
			records.find((bot) => bot.id === createdBy.botId && !bot.deleted);
		const canReply = (bot: Bot) =>
			!modelProblem(bot, chatBots.models.data?.models, { directChat: directChatIn(chatId) });
		if (creator && (!defaultBot || canReply(creator) || !canReply(defaultBot))) {
			return { ...creator, chatId, isCreator: true };
		}
		return defaultBot && { ...defaultBot, chatId };
	}
	const answering = recipient();
	const bot: AskedBot | undefined = answering && {
		...answering,
		repliesIn: (chatId) =>
			composerReplies(
				{ kind: "bots", bots: [botParticipantOf(answering)] },
				{ ...chatBots, directChat: directChatIn(chatId) },
			),
	};
	return {
		file,
		owner,
		memberId,
		fileDraft,
		posted,
		/** Where the editor's requests go, panel or not. */
		bot,
		/**
		 * The file's chat beside its editor, or nothing: none while the editor
		 * joins, and none beside the file's own chat, which stays as it is.
		 */
		panelFor(access: FileEditorAccess) {
			if (!bot || access === "closed" || access === "opening") return undefined;
			if (besideChatId !== undefined && bot.chatId === besideChatId) return undefined;
			const readOnly = access === "view";
			if (readOnly && (besideChat || !bot.chatId)) return undefined;
			return { bot, readOnly };
		},
		compactChatOpen,
		setCompactChatOpen,
	};
}

export type FileChat = ReturnType<typeof useFileChat>;
