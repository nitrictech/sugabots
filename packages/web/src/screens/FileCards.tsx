import { ChevronRight } from "@nitric/suga-icons";
import {
	filesWrittenBy,
	type MessagePart,
	type ToolCallPart,
	type WrittenFile,
	type WrittenFilePart,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Suspense, useId, useState } from "react";
import { useFile } from "@/lib/files.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { FILE_KINDS, OutsideRunPageNote } from "./file-kinds.tsx";

/** A file as a message shows it: at the version written. */
export type FileAsWritten = Omit<WrittenFilePart, "type">;

/**
 * The files a message shows, each a card at the version written that
 * opens it large: those its reply's calls wrote, under its tool line, or, on an
 * automation's posted result, those its run wrote.
 */
export function FileCards({
	parts,
	botName,
	onOpen,
	previews = true,
	pinned = false,
}: {
	parts: readonly MessagePart[];
	/** The bot or member who wrote the message, whom each card names as its maker. */
	botName: string;
	onOpen: (fileId: string, version?: number) => void;
	/** A result in an automation feed opens the version its run produced. */
	pinned?: boolean;
	/** Whether each card shows its preview over its line; without, it is only its line. */
	previews?: boolean;
}) {
	const written = writtenIn(parts);
	if (written.length === 0) return null;
	return (
		<ul className="flex w-full flex-col gap-2 pt-1 pb-1.5">
			{written.map((file) => (
				<li key={file.fileId}>
					<FileCard
						file={file}
						botName={botName}
						preview={previews}
						onOpen={() => (pinned ? onOpen(file.fileId, file.version) : onOpen(file.fileId))}
					/>
				</li>
			))}
		</ul>
	);
}

function FileCard({
	file,
	botName,
	preview,
	onOpen,
}: {
	file: FileAsWritten;
	botName: string;
	preview: boolean;
	onOpen: () => void;
}) {
	const query = useFile(file.fileId, file.version);
	const shown = query.data?.kind === "upload" ? undefined : query.data;
	const content = !query.isError
		? shown?.content
		: isApiFailure(query.error) && query.error._tag === "NotFound"
			? "deleted"
			: "failed";
	return (
		<FileCardView
			key={`${file.fileId}:${file.version}:${shown?.outsideRun ?? ""}`}
			file={file}
			botName={botName}
			content={content}
			outsideRun={shown?.outsideRun}
			preview={preview}
			onOpen={onOpen}
		/>
	);
}

/**
 * A file among the messages: a preview of its content on top, as its kind
 * shows it in place, over a line that says which bot made it, so a page is
 * never taken for the app's own screens (a page can draw anything, a
 * sign-in form included), and opens it large. A page from outside the run
 * loads only once asked.
 */
export function FileCardView({
	file,
	botName,
	content,
	outsideRun,
	preview = true,
	onOpen,
}: {
	file: FileAsWritten;
	/** Absent where who made it isn't known. */
	botName?: string;
	/**
	 * Still loading while absent. Only its line is shown if it could not be
	 * loaded, and only its name, not to be opened, once it has been deleted.
	 */
	content: string | "failed" | "deleted" | undefined;
	outsideRun?: WrittenFile["outsideRun"];
	/** Whether it shows its preview over its line; without, it is only its line. */
	preview?: boolean;
	onOpen: () => void;
}) {
	const [pageLoaded, setPageLoaded] = useState(false);
	const detailsId = useId();
	const kind = FILE_KINDS[file.kind];
	const outsidePage = file.kind === "html" ? outsideRun : undefined;
	const deleted = content === "deleted";
	const available = !deleted && content !== "failed";
	return (
		<Surface
			as="article"
			variant="card"
			aria-label={file.title}
			aria-describedby={deleted ? undefined : detailsId}
			className="max-w-md"
		>
			{preview && available && (
				<>
					{outsidePage && !pageLoaded ? (
						<div className="flex flex-col items-start gap-2 px-4 py-3">
							<OutsideRunPageNote source={outsidePage} />
							<Button
								variant="secondary"
								size="sm"
								aria-label={`Load page ${file.title}`}
								onClick={() => setPageLoaded(true)}
							>
								Load page
							</Button>
						</div>
					) : (
						<kind.Inline
							title={file.title}
							content={content}
							at={{ fileId: file.fileId, version: file.version }}
							onOpen={onOpen}
						/>
					)}
					<Separator />
				</>
			)}
			<ListRow onClick={deleted ? undefined : onOpen}>
				<kind.Icon aria-hidden className="shrink-0" />
				<span className="flex min-w-0 flex-1 flex-col gap-0.5 wrap-anywhere">
					{!deleted && <span className="sr-only">Open </span>}
					<Text size="sm" weight="medium" tone={deleted ? "muted" : "foreground"}>
						{deleted ? <s>{file.title}</s> : file.title}
					</Text>
					{/* The details describe the card without changing the button's name as a deck loads. */}
					<Text
						id={detailsId}
						aria-hidden={!deleted}
						size="xs"
						tone="muted"
						className="flex flex-wrap gap-x-3"
					>
						<span>
							{kind.label}
							{botName && ` by ${botName}`}
							{deleted && ", deleted"}
						</span>
						{kind.Detail && available && content !== undefined && (
							<Suspense fallback={null}>
								<kind.Detail content={content} />
							</Suspense>
						)}
					</Text>
				</span>
				{!deleted && <ChevronRight aria-hidden className="shrink-0" />}
			</ListRow>
		</Surface>
	);
}

/**
 * Each file the parts show, once: those a posted result carries, and
 * those a reply's calls wrote.
 */
export function writtenIn(parts: readonly MessagePart[]): WrittenFilePart[] {
	const carried = parts.filter((part): part is WrittenFilePart => part.type === "written_file");
	const calls = parts.filter((part): part is ToolCallPart => part.type === "tool_call");
	const byId = new Map([...carried, ...filesWrittenBy(calls)].map((file) => [file.fileId, file]));
	return [...byId.values()];
}
