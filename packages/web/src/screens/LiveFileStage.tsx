import {
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type LiveFileKind,
	type WrittenFile,
} from "@sugabots/contracts";
import { readFileNameChanged } from "@sugabots/contracts/live-document";
import { useQueryClient } from "@tanstack/react-query";
import { FileType, Presentation, Printer } from "lucide-react";
import { type ComponentType, useCallback, useEffect, useState } from "react";
import { useProjectChats } from "@/lib/chats.ts";
import { downloadPdf, downloadPowerPoint, downloadWord, fileKey, filesKey } from "@/lib/files.ts";
import { type ResourceOwner, resourceProjectId, useLeadBot } from "@/lib/resource-owner.tsx";
import type { CloseStage } from "@/shell/Stage.tsx";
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
	file: WrittenFile & { kind: LiveFileKind };
	as: Editing;
	/** Newest first. */
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
	deletion: Deletion | undefined;
}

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
	return <LiveFileStageView {...props} joined={joined} />;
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
	const chats = projectChats.data?.chats ?? [];
	const chatBot = useAskedBot({
		chatId: file.chatId ?? undefined,
		madeBy: file.createdBy,
		leadBot,
	});
	const bot =
		file.chatId === null && chats.length && leadBot
			? {
					id: leadBot.id,
					name: leadBot.name,
					handle: undefined,
					chats,
				}
			: chatBot;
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
	return (
		<FileStageView
			{...view}
			live={{
				editor: (
					<Editor
						joined={joined}
						title={file.title}
						as={as}
						bot={bot}
						onImport={onImport}
						onPresent={onPresent}
						presenceSlot={presenceSlot}
						statusSlot={statusSlot}
					/>
				),
				presence: <span ref={setPresenceSlot} className="flex min-w-16 items-center gap-2" />,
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
