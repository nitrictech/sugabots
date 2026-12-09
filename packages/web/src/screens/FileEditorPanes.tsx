import { cn } from "cn";
import { MessageSquare } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import { flushSync } from "react-dom";
import { useChatEvents } from "@/lib/chat-events.ts";
import { useComposerAttachments } from "@/lib/composer-attachments.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { STAGE_BODY_PADDING } from "@/shell/Stage.tsx";
import { Button } from "@/ui/button.tsx";
import { useFileDraftSubmissions } from "./edit-submissions.ts";
import { FileChatPanel, MIN_FILE_CHAT_WIDTH_PX, useFileChatTypers } from "./FileChatPanel.tsx";
import type { FileChat, FileEditorAccess } from "./file-chat.ts";
import { FILE_KINDS } from "./file-kinds.tsx";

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
	const editorPadding = FILE_KINDS[file.kind].fillsStage ? undefined : STAGE_BODY_PADDING;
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
	const panelChatId = bot?.chatId ?? undefined;
	useChatEvents(panelChatId);
	// On a phone the file covers the chat beside it, so the editor says who is at work there.
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const typers = useFileChatTypers({
		chatId: panel || phone ? (chat.bot?.chatId ?? undefined) : undefined,
		botId: chat.bot?.id,
		memberId,
	});
	const [suggestionsList, setSuggestionsList] = useState<HTMLElement | null>(null);
	return {
		editorBot:
			access === "edit" && chat.bot
				? {
						...chat.bot,
						// Without the panel, how a request went is said in the editor.
						chatOpen: chatOpen && panel !== undefined,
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
			if (opening)
				return <div className={cn("flex min-h-0 flex-1 flex-col", editorPadding)}>{editor}</div>;
			return (
				<div ref={measureEditor} className="@container flex min-h-0 min-w-0 flex-1">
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
							editorPadding,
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
