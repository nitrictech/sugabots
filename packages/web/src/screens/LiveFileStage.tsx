import {
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type LiveFileKind,
	type WrittenFile,
} from "@sugabots/contracts";
import { readFileNameChanged, suggestionsFromAttributes } from "@sugabots/contracts/live-document";
import { textWithoutSuggestions } from "@sugabots/contracts/live-document-text";
import { useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, type ComponentType, useCallback, useEffect, useState } from "react";
import { downloadBlob, fileKey, filesKey } from "@/lib/files.ts";
import { type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import { SuggestionAuthorName, useWorkspaceSuggestionNames } from "@/lib/suggestion-author-name.ts";
import type { CloseStage } from "@/shell/Stage.tsx";
import { useToastActions } from "@/ui/toast.tsx";
import { type Deletion, FileStageView } from "./Files.tsx";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import {
	type Editing,
	type JoinedDocument,
	type LiveFile,
	OutOfDateNotice,
	type Present,
	readLiveDocument,
	useJoinedDocument,
} from "./live-editor.tsx";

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
	const authorName = useWorkspaceSuggestionNames();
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
		<SuggestionAuthorName value={authorName}>
			<LiveFileStageView {...props} joined={joined} />
		</SuggestionAuthorName>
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
	file,
	as,
	versions,
	now,
	onVersionChange,
	onClose,
	deletion,
	joined,
}: Omit<LiveFileStageProps, "owner"> & {
	/** The file's live document as this tab has joined it; nothing until it has begun to. */
	joined: JoinedDocument | undefined;
}) {
	const { add, close } = useToastActions();
	useEffect(() => () => close(fileSizeToastId(file.id)), [close, file.id]);
	const live = joined?.state === "open" || joined?.state === "recovering" ? joined : undefined;
	// A function kept in state is set with one that returns it, or React would call it.
	const [present, setPresent] = useState<Present>();
	const onPresent = useCallback(
		(presenter: Present | undefined) => setPresent(() => presenter),
		[],
	);
	const [presenceSlot, setPresenceSlot] = useState<HTMLElement | null>(null);
	const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
	const view = {
		file,
		versions,
		now,
		onVersionChange,
		onClose,
		deletion,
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
	const Editor = LIVE_EDITORS[file.kind];
	return (
		<FileStageView
			{...view}
			live={{
				editor: (
					<div
						inert={live.state === "recovering"}
						aria-busy={live.state === "recovering"}
						className="flex min-h-0 min-w-0 flex-1 flex-col"
					>
						<Editor
							key={`${live.provider.document.guid}:${live.readOnly}`}
							joined={live}
							title={file.title}
							as={as}
							onPresent={onPresent}
							presenceSlot={presenceSlot}
							statusSlot={statusSlot}
							onEditTooLarge={(action, excess) => add(fileSizeToast(file, { action, excess }))}
						/>
					</div>
				),
				presence: <span ref={setPresenceSlot} className="flex items-center gap-2" />,
				// A phone's header has room for the title or the word beside it, and the title says more.
				status: <span ref={setStatusSlot} className="max-md:hidden" />,
				// A recovering editor still holds the edits the server refused.
				readForExport: live.state === "open" ? readForExport : undefined,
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
