import {
	isMessageFile,
	isRichTextFile,
	type ListedFile,
	type LiveFileKind,
	type RichTextFileKind,
	type WrittenFile,
} from "@sugabots/contracts";
import { textOfBoard } from "@sugabots/contracts/boards";
import { boardFromLive } from "@sugabots/contracts/live-board";
import {
	LIVE_DOCUMENT_PARTICIPANT,
	readFileNameChanged,
	suggestionsFromAttributes,
} from "@sugabots/contracts/live-document";
import { textWithoutSuggestions, withoutSuggestions } from "@sugabots/contracts/live-document-text";
import { presentedDeckOf } from "@sugabots/contracts/live-slides";
import { useQueryClient } from "@tanstack/react-query";
import { FileType, Presentation, Printer } from "lucide-react";
import {
	type ComponentProps,
	type ComponentType,
	useCallback,
	useEffect,
	useEffectEvent,
	useLayoutEffect,
	useMemo,
	useState,
} from "react";
import type { Doc } from "yjs";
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
import { SuggestionAuthor, useWorkspaceSuggestionAuthors } from "@/lib/suggestion-author.ts";
import { useToastActions } from "@/ui/toast.tsx";
import type { SuggestionsInChat } from "./FileChatSuggestions.tsx";
import type { ExportOption } from "./FileExport.tsx";
import type { AskedBot } from "./file-chat.ts";
import { ArtboardFrame } from "./HtmlFrame.tsx";
import { LiveBoard } from "./LiveBoard.tsx";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import {
	type Editing,
	type FileImport,
	type JoinedDocument,
	type LiveFile,
	memberParticipant,
	type Present,
	readLiveDocument,
	useJoinedDocument,
} from "./live-editor.tsx";

/*
 * What a file members edit live takes from the editors' libraries, which
 * load with the first such file opened. The file's stage, with its chat, is
 * drawn without them, so it stays in place while they load.
 */

type EditedFile = WrittenFile & { kind: RichTextFileKind };

/** A file's live document as this tab has joined it, with the editor that holds it once it is open. */
export interface JoinedLiveFile {
	document: JoinedDocument<LiveFileKind>;
	Editor: typeof LiveFileEditor;
}

/**
 * Joins `file`'s live document for as long as it is mounted, and tells
 * `onJoinedChange` how far it has got. It draws nothing itself: the stage
 * holds the editor it gives once the document is open.
 */
export function LiveFileJoin({
	file,
	memberId,
	projectId,
	onJoinedChange,
}: {
	file: WrittenFile & { kind: LiveFileKind };
	memberId: string;
	/** The project listing the file, whose list keeps the name members give it. */
	projectId: string;
	onJoinedChange: (joined: JoinedLiveFile | undefined) => void;
}) {
	const { add } = useToastActions();
	const { title } = file;
	const joined = useJoinedDocument(file, memberId, (draft) => {
		if (!draft) {
			add({ title: "Your board change wasn’t kept." });
			return;
		}
		const { blob, extension } = draft;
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
	const provider = joined?.provider;
	useEffect(() => {
		if (!provider) return;
		const refreshName = ({ payload }: { payload: string }) => {
			const event = readFileNameChanged(payload);
			if (event._tag === "None") return;
			const { title } = event.value;
			queries.setQueryData<WrittenFile>(
				fileKey(file.id),
				(cached) => cached && { ...cached, title },
			);
			queries.setQueryData<readonly ListedFile[]>(filesKey(projectId), (files) =>
				files?.map((listed) =>
					listed.id === file.id && !isMessageFile(listed) ? { ...listed, title } : listed,
				),
			);
		};
		provider.on("stateless", refreshName);
		return () => {
			provider.off("stateless", refreshName);
		};
	}, [provider, queries, file.id, projectId]);
	const joinedFile = useMemo(
		() => joined && { document: joined, Editor: LiveFileEditor },
		[joined],
	);
	useLayoutEffect(() => onJoinedChange(joinedFile), [joinedFile, onJoinedChange]);
	useLayoutEffect(() => () => onJoinedChange(undefined), [onJoinedChange]);
	return null;
}

/** How the stage's Export reads a file from the editor on its live document. */
export interface LiveFileExports {
	/** Reads accepted text on download, or reports an unreadable file and returns no text. Unavailable during recovery. */
	readForExport: (() => string | undefined) | undefined;
	officeExports: readonly ExportOption[];
}

/**
 * The editor on the live document of `file` this tab has `joined`, holding
 * the schema of the file's kind. It tells the stage how to export the file
 * as it is edited, and, for a deck, how to present it.
 */
export function LiveFileEditor(props: LiveFileEditorProps) {
	const { file, joined } = props;
	if (file.id !== joined.file.id || file.kind !== joined.file.kind) return null;
	return isRichTextEditor(props) ? <RichTextFileEditor {...props} /> : <LiveBoardFile {...props} />;
}

function isRichTextEditor(
	props: LiveFileEditorProps,
): props is LiveFileEditorProps<RichTextFileKind> {
	return isRichTextFile(props.file) && isRichTextFile(props.joined.file);
}

function LiveBoardFile({ joined, as, onExportsChange }: LiveFileEditorProps) {
	const { provider, file } = joined;
	const { awareness, document } = provider;
	useEffect(() => {
		awareness?.setLocalStateField(LIVE_DOCUMENT_PARTICIPANT, memberParticipant(as));
	}, [awareness, as]);
	useLayoutEffect(() => {
		onExportsChange({
			readForExport: () => textOfBoard(boardFromLive(document)),
			officeExports: [],
		});
		return () => onExportsChange(undefined);
	}, [document, onExportsChange]);
	return (
		awareness && (
			<div className="min-h-0 flex-1">
				<LiveBoard
					fileId={file.id}
					doc={document}
					awareness={awareness}
					mayChange={provider.authorizedScope === "read-write"}
					renderArtboard={(artboard, designSystem) => (
						<ArtboardFrame designSystem={designSystem} fileId={file.id} artboard={artboard} />
					)}
				/>
			</div>
		)
	);
}

interface LiveFileEditorProps<Kind extends LiveFileKind = LiveFileKind> {
	joined: JoinedDocument<Kind>;
	file: WrittenFile & { kind: Kind };
	as: Editing;
	bot: AskedBot | undefined;
	presenceSlot: HTMLElement | null;
	statusSlot: HTMLElement | null;
	suggestionsInChat: SuggestionsInChat | undefined;
	onPresent: (present: Present | undefined) => void;
	onExportsChange: (exports: LiveFileExports | undefined) => void;
	/** Takes away a file made for an import it refused. */
	onImportRefused: (() => void) | undefined;
}

function RichTextFileEditor({
	joined,
	file,
	as,
	bot,
	presenceSlot,
	statusSlot,
	suggestionsInChat,
	onPresent,
	onExportsChange,
	onImportRefused,
}: LiveFileEditorProps<RichTextFileKind>) {
	const authorOf = useWorkspaceSuggestionAuthors();
	const { add, close } = useToastActions();
	useEffect(() => () => close(fileSizeToastId(file.id)), [close, file.id]);
	// A function kept in state is set with one that returns it, or React would call it.
	const [importFile, setImportFile] = useState<FileImport>();
	const onImport = useCallback(
		(importer: FileImport | undefined) => setImportFile(() => importer),
		[],
	);
	// The file was made for this import, so one that refused it is deleted, which goes back to the
	// files, where the import's notice says why.
	const deleteRefusedFile = useEffectEvent(() => onImportRefused?.());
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
	const exports = useMemo(() => liveFileExports(joined, file, add), [joined, file, add]);
	useLayoutEffect(() => onExportsChange(exports), [exports, onExportsChange]);
	useLayoutEffect(() => () => onExportsChange(undefined), [onExportsChange]);
	const Editor = LIVE_EDITORS[file.kind];
	return (
		<SuggestionAuthor value={authorOf}>
			<Editor
				key={`${joined.provider.document.guid}:${joined.readOnly}`}
				joined={joined}
				title={file.title}
				as={as}
				bot={bot}
				onImport={onImport}
				onPresent={onPresent}
				presenceSlot={presenceSlot}
				statusSlot={statusSlot}
				onEditTooLarge={(action, excess) => add(fileSizeToast(file, { action, excess }))}
				suggestionsInChat={suggestionsInChat}
			/>
		</SuggestionAuthor>
	);
}

type AddToast = ReturnType<typeof useToastActions>["add"];

function liveFileExports(joined: JoinedDocument, file: EditedFile, add: AddToast): LiveFileExports {
	const readForExport = () => {
		try {
			const content = readLiveDocument(joined.provider.document, file.kind);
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
		if (everySlideSkipped(joined.provider.document)) {
			add(EVERY_SLIDE_SKIPPED);
			return;
		}
		saveDeckAs("pdf");
	};
	return {
		// A recovering editor still holds the edits the server refused.
		readForExport: joined.state === "open" ? readForExport : undefined,
		officeExports: OFFICE_EXPORTS[file.kind](file.id, savePdf, () => saveDeckAs("pptx")),
	};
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
const LIVE_EDITORS: Record<RichTextFileKind, ComponentType<ComponentProps<typeof LiveDeck>>> = {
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
	RichTextFileKind,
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
