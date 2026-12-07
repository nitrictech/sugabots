import {
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type LiveFileKind,
	type PlacedChat,
	type WrittenFile,
} from "@sugabots/contracts";
import { readFileNameChanged, suggestionsFromAttributes } from "@sugabots/contracts/live-document";
import { textWithoutSuggestions, withoutSuggestions } from "@sugabots/contracts/live-document-text";
import { presentedDeckOf } from "@sugabots/contracts/live-slides";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { FileType, MessageSquare, Presentation, Printer } from "lucide-react";
import {
	type ComponentProps,
	type ComponentType,
	type ReactNode,
	useCallback,
	useEffect,
	useEffectEvent,
	useState,
} from "react";
import { flushSync } from "react-dom";
import type { Doc } from "yjs";
import { useFileChatDraft } from "@/lib/chat-draft.ts";
import { useChatEvents } from "@/lib/chat-events.ts";
import { useProjectChats } from "@/lib/chats.ts";
import { useComposerAttachments } from "@/lib/composer-attachments.ts";
import { failureMessage } from "@/lib/failure.ts";
import {
	downloadBlob,
	downloadDeck,
	downloadPdf,
	downloadWord,
	fileKey,
	filesKey,
} from "@/lib/files.ts";
import { takeFileImport } from "@/lib/pending-file-import.ts";
import {
	ownerName,
	type ResourceOwner,
	resourceProjectId,
	useLeadBot,
} from "@/lib/resource-owner.tsx";
import { SuggestionAuthor, useWorkspaceSuggestionAuthors } from "@/lib/suggestion-author.ts";
import type { CloseStage } from "@/shell/Stage.tsx";
import { Button } from "@/ui/button.tsx";
import { useToastActions } from "@/ui/toast.tsx";
import { useFileDraftSubmissions } from "./edit-submissions.ts";
import { FileChatPanel, MIN_FILE_CHAT_WIDTH_PX, useFileChatTypers } from "./FileChatPanel.tsx";
import type { ExportOption } from "./FileExport.tsx";
import { type Deletion, FileStageView } from "./Files.tsx";
import type { FileChatPoint } from "./file-requests.ts";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import {
	type Editing,
	type FileImport,
	type JoinedDocument,
	type LiveFile,
	OutOfDateNotice,
	type Present,
	readLiveDocument,
	useJoinedDocument,
} from "./live-editor.tsx";
import { useAskedBot } from "./live-editor-overlays.tsx";

interface LiveFileStageProps {
	owner: ResourceOwner;
	navigation?: ReactNode;
	besideChat?: PlacedChat;
	/** A message to point out in the file's chat, such as the edit request View goes to. */
	chatPoint?: FileChatPoint;
	file: WrittenFile & { kind: LiveFileKind };
	as: Editing;
	/** Newest first. */
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
	deletion: Deletion | undefined;
	onRename?: (title: string) => Promise<void>;
}

const MIN_FILE_EDITOR_WIDTH_PX = 648;
const FILE_PANE_GAP_PX = 8;

/**
 * A file members edit live opened large at its current version, edited
 * where it is read, once this tab has joined the file's live document.
 */
export function LiveFileStage(props: LiveFileStageProps) {
	const authorOf = useWorkspaceSuggestionAuthors();
	const { add } = useToastActions();
	const { title } = props.file;
	const joined = useJoinedDocument(props.file, props.as.id, ({ blob, extension }) => {
		add({
			title: "Your latest edits couldn’t be saved",
			description: `“${title}” would be too large. Download your unsaved draft before closing this tab.`,
			priority: "high",
			timeout: 0,
			actionProps: {
				children: "Download draft",
				onClick: () => downloadBlob(blob, `${title} (unsaved)`, extension),
			},
		});
	});
	const tooLargeToOpen = joined?.state === "tooLarge";
	useEffect(() => {
		if (tooLargeToOpen)
			add({
				title: "This file is too large for live editing",
				description: "You can read and export the saved version.",
			});
	}, [tooLargeToOpen, add]);
	const queries = useQueryClient();
	const projectId = resourceProjectId(props.owner);
	const provider = joined?.provider;
	useEffect(() => {
		if (!provider) return;
		const refreshName = ({ payload }: { payload: string }) => {
			const event = readFileNameChanged(payload);
			if (event._tag === "None") return;
			const { title } = event.value;
			queries.setQueryData<WrittenFile>(
				fileKey(props.file.id),
				(file) => file && { ...file, title },
			);
			queries.setQueryData<readonly ListedFile[]>(filesKey(projectId), (files) =>
				files?.map((file) =>
					file.id === props.file.id && !isMessageFile(file) ? { ...file, title } : file,
				),
			);
		};
		provider.on("stateless", refreshName);
		return () => {
			provider.off("stateless", refreshName);
		};
	}, [provider, queries, props.file.id, projectId]);
	return (
		<SuggestionAuthor value={authorOf}>
			<LiveFileStageView {...props} joined={joined} />
		</SuggestionAuthor>
	);
}

/**
 * The stage of a file members edit live, holding the editor on `joined` in
 * place of the file's content, with who else is in it and whether what is
 * typed is saved. While the file's live document can't be joined, as when
 * the API refuses the member or can't be reached, the file is read instead,
 * at its current version, as an earlier one is.
 */
export function LiveFileStageView({
	navigation,
	owner,
	besideChat,
	chatPoint,
	file,
	as,
	versions,
	now,
	onVersionChange,
	onClose,
	deletion,
	onRename,
	joined,
}: LiveFileStageProps & {
	/** The file's live document as this tab has joined it; nothing until it has begun to. */
	joined: JoinedDocument | undefined;
}) {
	const { add, close } = useToastActions();
	useEffect(() => () => close(fileSizeToastId(file.id)), [close, file.id]);
	const leadBot = useLeadBot(owner);
	const projectChats = useProjectChats(file.chatId === null ? resourceProjectId(owner) : undefined);
	const openChats = projectChats.data?.chats.filter(({ chat }) => chat.resolvedAt === null);
	const chatBot = useAskedBot({
		chatId: file.chatId ?? undefined,
		madeBy: file.createdBy,
		leadBot,
	});
	const queries = useQueryClient();
	const [chatFitsBeside, setChatFitsBeside] = useState(false);
	const measureEditor = useCallback((pane: HTMLDivElement | null) => {
		if (!pane) return;
		const measure = () =>
			setChatFitsBeside(
				pane.clientWidth >= MIN_FILE_EDITOR_WIDTH_PX + FILE_PANE_GAP_PX + MIN_FILE_CHAT_WIDTH_PX,
			);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(pane);
		return () => observer.disconnect();
	}, []);
	const [compactChatOpen, setCompactChatOpen] = useState(false);
	const chatOpen = chatFitsBeside || compactChatOpen;
	const besideChatId =
		besideChat && besideChat.projectId === resourceProjectId(owner) ? besideChat.id : undefined;
	// The member's last chat about the file stays the default until the project's chats show it
	// resolved. A run's chat isn't among them, so it stays.
	const lastEditChatResolved =
		projectChats.data?.chats.some(
			({ chat }) => chat.id === file.lastEditChatId && chat.resolvedAt !== null,
		) ?? false;
	const fileDraft = useFileChatDraft(
		as.id,
		file.id,
		file.chatId ?? besideChatId ?? (lastEditChatResolved ? null : file.lastEditChatId) ?? null,
	);
	const { draft, setDraft, chatId, chooseChat, startedChatId } = fileDraft;
	// A message to point out shows the file, with its chat on the message's chat
	// for when the chat is open: beside the file at once, else from Chat.
	const [pointShown, setPointShown] = useState<string>();
	const [pointReached, setPointReached] = useState<string>();
	if (chatPoint && chatPoint.messageId !== pointShown) {
		setPointShown(chatPoint.messageId);
		if (file.chatId === null && chatId !== chatPoint.chatId) chooseChat(chatPoint.chatId);
		setCompactChatOpen(false);
	}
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
					chats: openChats,
					chatId,
					projectName: ownerName(owner),
				}
			: chatBot;
	// A file made in a chat takes requests only there, also when opened beside
	// the feed its run posted it to.
	const canRequestHere =
		!besideChat ||
		(besideChatId !== undefined &&
			(file.chatId === null ||
				chatBot?.chatId === besideChatId ||
				chatBot?.rootChatId === besideChatId));
	const bot =
		canRequestHere && recipient
			? {
					...recipient,
					chatOpen,
					onPosted: (id: string) => {
						posted(id);
						if (!chatFitsBeside) setCompactChatOpen(true);
					},
				}
			: undefined;
	const live = joined?.state === "open" || joined?.state === "recovering" ? joined : undefined;
	const attachments = useComposerAttachments(
		live && !live.readOnly ? bot?.chatId : undefined,
		startedChatId,
	);
	useFileDraftSubmissions(
		file.chatId === null ? file.id : undefined,
		as.id,
		fileDraft,
		attachments.items.length > 0,
	);
	// A viewer has the file's chat to read, unless it has none or it is open beside the file already.
	const panelBot = live?.readOnly && (!bot?.chatId || besideChat) ? undefined : bot;
	const panelChatId = live ? (panelBot?.chatId ?? undefined) : undefined;
	// Followed while the panel is closed too, so the page can say who is at work in it. A
	// chat the file is open beside follows itself, hidden behind the panel as it is.
	useChatEvents(panelChatId === besideChat?.id ? undefined : panelChatId);
	const typers = useFileChatTypers({ chatId: panelChatId, botId: panelBot?.id, memberId: as.id });
	// A function kept in state is set with one that returns it, or React would call it.
	const [importFile, setImportFile] = useState<FileImport>();
	const onImport = useCallback(
		(importer: FileImport | undefined) => setImportFile(() => importer),
		[],
	);
	// The file was made for this import, so one that refused it is deleted, which goes back to the
	// files, where the import's notice says why.
	const deleteRefusedFile = useEffectEvent(() => deletion?.onDelete());
	useEffect(() => {
		if (!importFile) return;
		const source = takeFileImport(file.id);
		if (!source) return;
		let left = false;
		void importFile(source).then((outcome) => {
			if (outcome === "refused" && !left) deleteRefusedFile();
		});
		return () => {
			left = true;
		};
	}, [file.id, importFile]);
	const [present, setPresent] = useState<Present>();
	const onPresent = useCallback(
		(presenter: Present | undefined) => setPresent(() => presenter),
		[],
	);
	const [presenceSlot, setPresenceSlot] = useState<HTMLElement | null>(null);
	const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
	const [suggestionsList, setSuggestionsList] = useState<HTMLElement | null>(null);
	const suggestionsInChat = suggestionsList
		? {
				list: suggestionsList,
				showEditor: () => {
					// The editor must be visible before scrolling to the suggestion.
					if (!chatFitsBeside) flushSync(() => setCompactChatOpen(false));
				},
			}
		: undefined;
	const view = {
		file,
		navigation,
		versions,
		now,
		onVersionChange,
		onClose,
		deletion,
		onRename,
		notice: joined?.state === "refused" && (
			<OutOfDateNotice noun={file.kind === "slides" ? "deck" : "document"} />
		),
	};
	if (!live)
		return <FileStageView {...view} openingEditor={!joined || joined.state === "opening"} />;
	const readForExport = () => {
		try {
			const content = readLiveDocument(live.provider.document, file.kind);
			return textWithoutSuggestions(suggestionsFromAttributes(content));
		} catch {
			add({
				title:
					file.kind === "slides"
						? "This deck can’t be exported here"
						: "This document can’t be exported here",
				description:
					"It has content this tab can’t read. Reload to get the latest editor, then export it.",
			});
			return undefined;
		}
	};
	const saveDeckAs = (format: "pptx" | "pdf") =>
		void downloadDeck(file, format).catch((cause) =>
			add({
				title: format === "pptx" ? "PowerPoint export failed" : "PDF export failed",
				description: failureMessage(cause),
				priority: "high",
				type: "error",
				timeout: 0,
			}),
		);
	// The API makes no PDF of a deck whose every slide is skipped, so the member is told why here.
	const savePdf = () => {
		if (file.kind !== "slides") return downloadPdf(file.id);
		if (everySlideSkipped(live.provider.document)) {
			add(EVERY_SLIDE_SKIPPED);
			return;
		}
		saveDeckAs("pdf");
	};
	const Editor = LIVE_EDITORS[file.kind];
	return (
		<FileStageView
			{...view}
			live={{
				editor: (
					<div
						ref={measureEditor}
						data-replaces-beside-chat={
							besideChat && panelBot?.chatId === besideChat.id ? "" : undefined
						}
						className="@container flex min-h-0 min-w-0 flex-1"
						style={{ gap: FILE_PANE_GAP_PX }}
					>
						{chatOpen && panelBot && (
							<FileChatPanel
								file={file}
								owner={owner}
								bot={panelBot}
								readOnly={live.readOnly}
								reservedEditorWidth={
									chatFitsBeside ? MIN_FILE_EDITOR_WIDTH_PX + FILE_PANE_GAP_PX : undefined
								}
								attachments={attachments}
								memberId={as.id}
								draft={draft}
								onDraftChange={setDraft}
								typers={typers}
								onChooseChat={chooseChat}
								onPosted={posted}
								suggestionsSlot={setSuggestionsList}
								pointTo={
									chatPoint &&
									chatPoint.chatId === panelBot.chatId &&
									chatPoint.messageId !== pointReached
										? chatPoint.messageId
										: undefined
								}
								onPointReached={setPointReached}
								onShowFile={chatFitsBeside ? undefined : () => setCompactChatOpen(false)}
							/>
						)}
						<div
							inert={live.state === "recovering"}
							aria-busy={live.state === "recovering"}
							style={
								panelBot && chatFitsBeside ? { minWidth: MIN_FILE_EDITOR_WIDTH_PX } : undefined
							}
							className={cn(
								"flex min-h-0 min-w-0 flex-1 flex-col",
								panelBot &&
									!chatFitsBeside &&
									compactChatOpen &&
									"hidden group-data-[full-screen]/stage:flex",
							)}
						>
							<Editor
								key={`${live.provider.document.guid}:${live.readOnly}`}
								joined={live}
								title={file.title}
								as={as}
								bot={
									live.readOnly || !bot
										? undefined
										: { ...bot, botsTyping: typers.filter(({ kind }) => kind === "bot") }
								}
								onImport={onImport}
								onPresent={onPresent}
								presenceSlot={presenceSlot}
								statusSlot={statusSlot}
								onEditTooLarge={(action, excess) => add(fileSizeToast(file, { action, excess }))}
								suggestionsInChat={live.state === "open" ? suggestionsInChat : undefined}
							/>
						</div>
					</div>
				),
				presence: (
					<>
						<span ref={setPresenceSlot} className="flex items-center gap-2" />
						{panelBot && !chatFitsBeside && (
							<Button
								size="sm"
								variant={chatOpen ? "muted" : "secondary"}
								aria-expanded={chatOpen}
								className="group-data-[full-screen]/stage:hidden"
								onClick={() => setCompactChatOpen(!compactChatOpen)}
							>
								<MessageSquare aria-hidden />
								{chatOpen ? "Hide chat" : "Chat"}
							</Button>
						)}
					</>
				),
				// A phone's header has room for the title or the word beside it, and the title says more.
				status: <span ref={setStatusSlot} className="max-md:hidden" />,
				// A recovering editor still holds the edits the server refused.
				readForExport: live.state === "open" ? readForExport : undefined,
				officeExports: OFFICE_EXPORTS[file.kind](file.id, savePdf, () => saveDeckAs("pptx")),
				present,
			}}
		/>
	);
}

const fileSizeToastId = (fileId: string) => `file-size:${fileId}`;

function fileSizeToast(
	{ id, kind }: LiveFile,
	refusal: { action: "paste" | "edit"; excess: number },
) {
	const notice = { id: fileSizeToastId(id), priority: "high" } as const;
	const noun = kind === "slides" ? "deck" : "document";
	const pasted = refusal.action === "paste";
	const amount = refusal.excess.toLocaleString("en");
	const unit = refusal.excess === 1 ? "character" : "characters";
	const nextStep = pasted ? "Try a smaller selection." : `Shorten the ${noun} to make room.`;
	return {
		...notice,
		title: pasted ? "Paste is too large" : "This edit is too large",
		description: `That would put this ${noun} ${amount} ${unit} over its limit. ${nextStep}`,
	};
}

/**
 * The editor of each kind of file members edit live, which holds the schema
 * of the kind of the file it is given. A kind members come to edit live is a
 * type error here until it has one.
 */
const LIVE_EDITORS: Record<LiveFileKind, ComponentType<ComponentProps<typeof LiveDeck>>> = {
	markdown: LiveDocument,
	slides: LiveDeck,
};

/**
 * Whether every slide of the deck `document` holds is skipped when
 * presenting, as members see it now, without its pending suggestions:
 * `false` when this tab can't read it, which leaves the API to say.
 */
function everySlideSkipped(document: Doc): boolean {
	try {
		const deck = suggestionsFromAttributes(readLiveDocument(document, "slides"));
		return presentedDeckOf(withoutSuggestions(deck)) === undefined;
	} catch {
		return false;
	}
}

const EVERY_SLIDE_SKIPPED = {
	title: "Every slide is skipped",
	description: "To include a slide in the PDF, open its menu and choose Unskip slide.",
};

const pdfExport = (onSave: () => void) => ({
	label: "PDF",
	description: ".pdf file to share or print",
	Icon: Printer,
	onSave,
});

/** Each live editor's Office export formats. */
const OFFICE_EXPORTS: Record<
	LiveFileKind,
	(fileId: string, savePdf: () => void, savePowerPoint: () => void) => readonly ExportOption[]
> = {
	markdown: (fileId, savePdf) => [
		{
			label: "Word",
			description: "Editable .docx document",
			Icon: FileType,
			onSave: () => downloadWord(fileId),
		},
		pdfExport(savePdf),
	],
	slides: (_fileId, savePdf, savePowerPoint) => [
		{
			label: "PowerPoint",
			description: "Editable .pptx presentation",
			Icon: Presentation,
			onSave: savePowerPoint,
		},
		pdfExport(savePdf),
	],
};
