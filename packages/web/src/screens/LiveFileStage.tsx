import {
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type LiveFileKind,
	type WrittenFile,
} from "@sugabots/contracts";
import { readFileNameChanged } from "@sugabots/contracts/live-document";
import { useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { FileType, MessageSquare, Presentation, Printer } from "lucide-react";
import { type ComponentType, useCallback, useEffect, useState } from "react";
import { useFileChatDraft } from "@/lib/chat-draft.ts";
import { useProjectChats } from "@/lib/chats.ts";
import { useComposerAttachments } from "@/lib/composer-attachments.ts";
import { downloadPdf, downloadPowerPoint, downloadWord, fileKey, filesKey } from "@/lib/files.ts";
import {
	ownerName,
	type ResourceOwner,
	resourceProjectId,
	useLeadBot,
} from "@/lib/resource-owner.tsx";
import type { CloseStage } from "@/shell/Stage.tsx";
import { Button } from "@/ui/button.tsx";
import { FileChatPanel, MIN_FILE_CHAT_WIDTH_PX } from "./FileChatPanel.tsx";
import { type Deletion, FileStageView, type OfficeFile } from "./Files.tsx";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import {
	type Editing,
	type FileImport,
	type JoinedDocument,
	OutOfDateNotice,
	type Present,
	useJoinedDocument,
} from "./live-editor.tsx";
import { type AskedBot, useAskedBot } from "./live-editor-overlays.tsx";

interface LiveFileStageProps {
	owner: ResourceOwner;
	besideChatId?: string;
	file: WrittenFile & { kind: LiveFileKind };
	as: Editing;
	/** Newest first. */
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
	deletion: Deletion | undefined;
}

const MIN_FILE_EDITOR_WIDTH_PX = 648;
const FILE_PANE_GAP_PX = 8;

/**
 * A file members edit live opened large at its current version, edited
 * where it is read, once this tab has joined the file's live document.
 */
export function LiveFileStage(props: LiveFileStageProps) {
	const joined = useJoinedDocument(props.file, props.as.id);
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
	return <LiveFileStageView key={`${props.as.id}:${props.file.id}`} {...props} joined={joined} />;
}

/**
 * The stage of a file members edit live, holding the editor on `joined` in
 * place of the file's content, with who else is in it and whether what is
 * typed is saved. While the file's live document can't be joined, as when
 * the API refuses the member or can't be reached, the file is read instead,
 * at its current version, as an earlier one is.
 */
export function LiveFileStageView({
	owner,
	besideChatId,
	file,
	as,
	versions,
	now,
	onVersionChange,
	onClose,
	deletion,
	joined,
}: LiveFileStageProps & {
	/** The file's live document as this tab has joined it; nothing until it has begun to. */
	joined: JoinedDocument | undefined;
}) {
	const leadBot = useLeadBot(owner);
	const projectChats = useProjectChats(file.chatId === null ? resourceProjectId(owner) : undefined);
	const chats = projectChats.data?.chats;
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
	const { draft, setDraft, chatId, chooseChat, followPostedChat, needsDestination } =
		useFileChatDraft(as.id, file.id, file.chatId ?? besideChatId ?? file.lastEditChatId ?? null);
	const chooseDraftDestination = file.chatId === null && needsDestination;
	function posted(id: string) {
		if (file.chatId === null) {
			followPostedChat(id);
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
					id: leadBot.id,
					name: leadBot.name,
					handle: undefined,
					chats,
					chatId,
					projectName: ownerName(owner),
				}
			: chatBot;
	const bot = recipient && {
		...recipient,
		chatOpen,
		onPosted: (id: string) => {
			posted(id);
			if (!chatFitsBeside) setCompactChatOpen(true);
		},
	};
	const attachments = useComposerAttachments(
		joined?.state === "open" && !joined.readOnly && bot && !chooseDraftDestination
			? bot.chatId
			: undefined,
	);
	// A function kept in state is set with one that returns it, or React would call it.
	const [importFile, setImportFile] = useState<FileImport>();
	const onImport = useCallback(
		(importer: FileImport | undefined) => setImportFile(() => importer),
		[],
	);
	const [present, setPresent] = useState<Present>();
	const onPresent = useCallback(
		(presenter: Present | undefined) => setPresent(() => presenter),
		[],
	);
	const [presenceSlot, setPresenceSlot] = useState<HTMLElement | null>(null);
	const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
	const view = { owner, file, versions, now, onVersionChange, onClose, deletion };
	if (joined?.state !== "open") {
		return (
			<FileStageView
				{...view}
				openingEditor={!joined || joined.state === "opening"}
				notice={
					joined?.state === "refused" && (
						<OutOfDateNotice noun={file.kind === "slides" ? "deck" : "document"} />
					)
				}
			/>
		);
	}
	const Editor = LIVE_EDITORS[file.kind];
	const panelBot = joined.readOnly && (!bot?.chatId || besideChatId) ? undefined : bot;
	return (
		<FileStageView
			{...view}
			live={{
				openChat: panelBot ? () => setCompactChatOpen(true) : undefined,
				editor: (
					<div
						ref={measureEditor}
						data-file-chat={panelBot ? "" : undefined}
						className="@container flex min-h-0 min-w-0 flex-1"
						style={{ gap: FILE_PANE_GAP_PX }}
					>
						{chatOpen && panelBot && (
							<FileChatPanel
								file={file}
								owner={owner}
								bot={panelBot}
								readOnly={joined.readOnly}
								reservedEditorWidth={
									chatFitsBeside ? MIN_FILE_EDITOR_WIDTH_PX + FILE_PANE_GAP_PX : undefined
								}
								attachments={attachments}
								memberId={as.id}
								draft={draft}
								needsDestination={chooseDraftDestination}
								onDraftChange={setDraft}
								besideChatId={besideChatId}
								onChooseChat={chooseChat}
								onPosted={posted}
							/>
						)}
						<div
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
								key={joined.readOnly ? "reader" : "editor"}
								joined={joined}
								title={file.title}
								as={as}
								bot={joined.readOnly ? undefined : bot}
								onImport={onImport}
								onPresent={onPresent}
								presenceSlot={presenceSlot}
								statusSlot={statusSlot}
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
				officeFile: OFFICE_FILES[file.kind](file.id, importFile),
				present,
			}}
		/>
	);
}

/** What the stage gives the editor of a file members edit live, whatever its kind. */
interface LiveEditing {
	joined: JoinedDocument;
	title: string;
	as: Editing;
	bot: AskedBot | undefined;
	/** Given how to replace what is edited with an office file's content once the editor is up. */
	onImport: (importFile: FileImport | undefined) => void;
	/** Given how to start presenting what is edited once the editor is up, by the editor of a kind that is presented. */
	onPresent: (present: Present | undefined) => void;
	presenceSlot: HTMLElement | null;
	statusSlot: HTMLElement | null;
}

/**
 * The editor of each kind of file members edit live, which holds the schema
 * of the kind of the file it is given. A kind members come to edit live is a
 * type error here until it has one.
 */
const LIVE_EDITORS: Record<LiveFileKind, ComponentType<LiveEditing>> = {
	markdown: LiveDocument,
	slides: LiveDeck,
};

/** Each kind's office file, saved as and imported from, for the file `fileId`. */
const OFFICE_FILES: Record<
	LiveFileKind,
	(fileId: string, onImport: FileImport | undefined) => OfficeFile
> = {
	markdown: (fileId, onImport) => ({
		exports: [
			{
				label: "Word",
				description: "Editable .docx document",
				Icon: FileType,
				onSave: () => downloadWord(fileId),
			},
		],
		importLabel: "Import from Word (.docx)",
		accept: ".docx",
		onImport,
	}),
	slides: (fileId, onImport) => ({
		exports: [
			{
				label: "PowerPoint",
				description: "Editable .pptx presentation",
				Icon: Presentation,
				onSave: () => downloadPowerPoint(fileId),
			},
			{
				label: "PDF",
				description: ".pdf file to share or print",
				Icon: Printer,
				onSave: () => downloadPdf(fileId),
			},
		],
		importLabel: "Import from PowerPoint (.pptx)",
		accept: ".pptx",
		onImport,
	}),
};
