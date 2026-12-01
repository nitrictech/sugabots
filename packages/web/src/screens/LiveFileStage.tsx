import {
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type LiveFileKind,
	type WrittenFile,
} from "@sugabots/contracts";
import { readFileNameChanged } from "@sugabots/contracts/live-document";
import { useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, type ComponentType, useCallback, useEffect, useState } from "react";
import { fileKey, filesKey } from "@/lib/files.ts";
import { type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import type { CloseStage } from "@/shell/Stage.tsx";
import { type Deletion, FileStageView } from "./Files.tsx";
import { LiveDeck } from "./LiveDeck.tsx";
import { LiveDocument } from "./LiveDocument.tsx";
import {
	type Editing,
	type JoinedDocument,
	OutOfDateNotice,
	type Present,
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
	// A function kept in state is set with one that returns it, or React would call it.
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
						key={joined.readOnly ? "reader" : "editor"}
						joined={joined}
						title={file.title}
						as={as}
						onPresent={onPresent}
						presenceSlot={presenceSlot}
						statusSlot={statusSlot}
					/>
				),
				presence: <span ref={setPresenceSlot} className="flex items-center gap-2" />,
				// A phone's header has room for the title or the word beside it, and the title says more.
				status: <span ref={setStatusSlot} className="max-md:hidden" />,
				present,
			}}
		/>
	);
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
