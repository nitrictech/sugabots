import { cn } from "cn";
import { MessageSquare } from "lucide-react";
import {
	type ReactNode,
	useCallback,
	useEffectEvent,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { flushSync } from "react-dom";
import { useChatEvents } from "@/lib/chat-events.ts";
import { useComposerAttachments } from "@/lib/composer-attachments.ts";
import { STAGE_BODY_PADDING } from "@/shell/Stage.tsx";
import { Button } from "@/ui/button.tsx";
import { useFileDraftSubmissions } from "./edit-submissions.ts";
import { FileChatPanel, MIN_FILE_CHAT_WIDTH_PX, useFileChatTypers } from "./FileChatPanel.tsx";
import type { FileChat, FileEditorAccess } from "./file-chat.ts";

/** The narrowest the editor is shown beside its chat, with the stage's padding either side of it. */
const MIN_FILE_EDITOR_PANE_WIDTH_PX = 696;

export function useFileEditorPanes(chat: FileChat, access: FileEditorAccess) {
	const { owner, file, fileDraft, memberId, compactChatOpen, setCompactChatOpen } = chat;
	const opening = access === "opening";
	const panel = chat.panelFor(access);
	const bot = panel?.bot;
	const [chatFitsBeside, setChatFitsBeside] = useState(false);
	const measureEditor = useCallback((pane: HTMLDivElement | null) => {
		if (!pane) return;
		const measure = () =>
			setChatFitsBeside(pane.clientWidth >= MIN_FILE_EDITOR_PANE_WIDTH_PX + MIN_FILE_CHAT_WIDTH_PX);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(pane);
		return () => observer.disconnect();
	}, []);
	const chatOpen = chatFitsBeside || compactChatOpen;
	const attachments = useComposerAttachments(
		panel && !panel.readOnly ? panel.bot.chatId : undefined,
		fileDraft.startedChatId,
	);
	useFileDraftSubmissions(
		file.chatId === null ? file.id : undefined,
		memberId,
		fileDraft,
		attachments.items.length > 0,
	);
	// While this composer stands in for the chat beside the file, that chat's own is out of sight.
	// An editor that can't be joined brings that chat back, which takes what was typed here.
	const standsInForBesideChat = useRef(false);
	const returnDraft = useEffectEvent(() => {
		const files = attachments.items.map(({ file }) => file);
		if (!chat.returnDraft || (!fileDraft.draft.trim() && files.length === 0)) return;
		chat.returnDraft({ text: fileDraft.draft, files });
		fileDraft.setDraft("");
	});
	useLayoutEffect(() => {
		if (access === "closed" && standsInForBesideChat.current) returnDraft();
		standsInForBesideChat.current = chatOpen && !!panel?.replacesBesideChat && !panel.readOnly;
	});
	const panelChatId = bot?.chatId ?? undefined;
	// The chat beside the stage follows its own events even while its column is hidden.
	useChatEvents(panel?.replacesBesideChat ? undefined : panelChatId);
	const typers = useFileChatTypers({ chatId: panelChatId, botId: bot?.id, memberId });
	const [suggestionsList, setSuggestionsList] = useState<HTMLElement | null>(null);
	return {
		replacesBesideChat: !!panel?.replacesBesideChat,
		editorBot:
			access === "edit" && bot
				? {
						...bot,
						chatOpen,
						botsTyping: typers.filter(({ kind }) => kind === "bot"),
						onPosted: (id: string) => {
							chat.posted(id);
							if (!chatFitsBeside) setCompactChatOpen(true);
						},
					}
				: undefined,
		suggestionsInChat: suggestionsList
			? {
					list: suggestionsList,
					showEditor: () => {
						// The editor must be visible before scrolling to the suggestion.
						if (!chatFitsBeside) flushSync(() => setCompactChatOpen(false));
					},
				}
			: undefined,
		toggleChat: panel && !chatFitsBeside && (
			<Button
				size="sm"
				variant={chatOpen ? "secondary" : "outline"}
				aria-expanded={chatOpen}
				className="group-data-[full-screen]/stage:hidden"
				onClick={() => setCompactChatOpen(!compactChatOpen)}
			>
				<MessageSquare aria-hidden />
				{chatOpen ? "Hide chat" : "Chat"}
			</Button>
		),
		withEditor(editor: ReactNode, recovering = false) {
			if (opening && !panel)
				return (
					<div className={cn("flex min-h-0 flex-1 flex-col", STAGE_BODY_PADDING)}>{editor}</div>
				);
			return (
				<div
					ref={measureEditor}
					data-replaces-beside-chat={panel?.replacesBesideChat ? "" : undefined}
					className="@container flex min-h-0 min-w-0 flex-1"
				>
					{chatOpen && panel && (
						<FileChatPanel
							file={file}
							owner={owner}
							bot={panel.bot}
							readOnly={panel.readOnly}
							reservedEditorWidth={chatFitsBeside ? MIN_FILE_EDITOR_PANE_WIDTH_PX : undefined}
							attachments={attachments}
							memberId={memberId}
							draft={fileDraft.draft}
							onDraftChange={fileDraft.setDraft}
							typers={typers}
							onChooseChat={fileDraft.chooseChat}
							onPosted={chat.posted}
							suggestionsSlot={setSuggestionsList}
							pointTo={opening ? undefined : chat.pointTo}
							onPointReached={chat.onPointReached}
							onShowFile={chatFitsBeside ? undefined : () => setCompactChatOpen(false)}
						/>
					)}
					<div
						inert={recovering}
						aria-busy={recovering}
						style={
							panel && chatFitsBeside ? { minWidth: MIN_FILE_EDITOR_PANE_WIDTH_PX } : undefined
						}
						className={cn(
							"flex min-h-0 min-w-0 flex-1 flex-col",
							STAGE_BODY_PADDING,
							panel &&
								!chatFitsBeside &&
								compactChatOpen &&
								"hidden group-data-[full-screen]/stage:flex",
						)}
					>
						{editor}
					</div>
				</div>
			);
		},
	};
}
