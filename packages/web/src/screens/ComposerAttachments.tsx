import { MAX_ATTACHMENT_MEGABYTES, MAX_ATTACHMENTS_PER_MESSAGE } from "@sugabots/contracts";
import { CircleAlert, FileIcon, FileSpreadsheet, FileText, Info, RotateCcw, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { AttachmentUpload, ComposerAttachment } from "@/lib/composer-attachments.ts";
import {
	classifyFileLook,
	type FileLook,
	fileSizeLabel,
	parseExtension,
} from "@/lib/file-looks.ts";
import { formatCount, listNames } from "@/lib/name-list.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { MiddleTruncated } from "@/ui/primitives/middle-truncated.tsx";
import { Progress } from "@/ui/primitives/progress.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * Files in the order attached, with failures announced below the list.
 * The tray wraps and scrolls vertically on larger screens and scrolls
 * sideways on phones. Keyboard removal moves focus to the next remove
 * button, the previous one, or the draft through `focusDraft`.
 */
export function AttachmentTray({
	items,
	locked,
	onRemove,
	onRetry,
	focusDraft,
}: {
	items: readonly ComposerAttachment[];
	/** The entire first message is already on its way. */
	locked?: boolean;
	onRemove: (key: string) => void;
	onRetry: (key: string) => void;
	focusDraft: () => void;
}) {
	const tray = useRef<HTMLUListElement>(null);
	const failureIdPrefix = useId();
	const failures = buildFailureNotes(items);
	const failureNoteId = (key: string) => {
		const index = failures.findIndex((note) => note.keys.includes(key));
		return index === -1 ? undefined : `${failureIdPrefix}-${index}`;
	};

	function removeAt(index: number, key: string): void {
		const removeButtons = [
			...(tray.current?.querySelectorAll<HTMLButtonElement>("[data-remove-chip]") ?? []),
		];
		const button = removeButtons[index];
		// Only from the keyboard: a tap on a phone would otherwise raise its keyboard for the draft.
		if (button && button === document.activeElement && button.matches(":focus-visible")) {
			const neighbor = removeButtons[index + 1] ?? removeButtons[index - 1];
			if (neighbor) neighbor.focus();
			else focusDraft();
		}
		onRemove(key);
	}

	return (
		<>
			{items.length > 0 && (
				// Inline size containment keeps a long row from widening the composer on phones.
				<ul
					ref={tray}
					aria-label="Attached files"
					className="@container flex max-h-52 flex-wrap gap-x-2.5 gap-y-1.5 overflow-y-auto px-3 pt-2 max-sm:max-h-none max-sm:flex-nowrap max-sm:gap-x-2 max-sm:overflow-x-auto max-sm:px-2 max-sm:pt-1"
				>
					{items.map((attachment, index) => (
						<AttachmentChip
							key={attachment.key}
							attachment={attachment}
							locked={locked}
							failureId={failureNoteId(attachment.key)}
							onRemove={() => removeAt(index, attachment.key)}
							onRetry={() => onRetry(attachment.key)}
						/>
					))}
				</ul>
			)}
			<Stack role="status" gap={1} className="mx-3 mt-2 empty:hidden">
				{failures.map((note, index) => (
					<Row key={note.reason} id={`${failureIdPrefix}-${index}`} gap={2} align="start">
						<Text tone="destructive">
							<CircleAlert aria-hidden size={16} />
						</Text>
						<Text size="xs" className="min-w-0 wrap-anywhere">
							<Text weight="medium" tone="destructive">
								{note.names}
							</Text>
							: {note.reason}
						</Text>
					</Row>
				))}
			</Stack>
		</>
	);
}

/** The failed files, one note for each reason, naming the files it applies to. */
function buildFailureNotes(
	items: readonly ComposerAttachment[],
): { reason: string; names: string; keys: string[] }[] {
	const byReason = new Map<string, ComposerAttachment[]>();
	for (const item of items) {
		const reason = describeFailure(item.upload);
		if (reason) byReason.set(reason, [...(byReason.get(reason) ?? []), item]);
	}
	return [...byReason].map(([reason, failed]) => ({
		reason,
		names: listNames(failed.map(({ file }) => file.name)),
		keys: failed.map(({ key }) => key),
	}));
}

const TOO_LARGE_REASON = `Too large. ${MAX_ATTACHMENT_MEGABYTES} MB at most.`;

function describeFailure(upload: AttachmentUpload): string | undefined {
	if (upload.state === "tooLarge") return TOO_LARGE_REASON;
	if (upload.state === "failed") return upload.reason;
	return undefined;
}

/** Says how many files of the latest batch were left out for going over the limit. */
export function LeftOutNote({ count }: { count: number }) {
	return (
		<Row role="status" gap={2} align="start" className="mx-3 mt-2 empty:hidden">
			{count > 0 && (
				<>
					<Info aria-hidden size={16} className="shrink-0" />
					<Text size="xs">
						{formatCount(count, "file wasn't", "files weren't")} added. A message can have{" "}
						{MAX_ATTACHMENTS_PER_MESSAGE} at most.
					</Text>
				</>
			)}
		</Row>
	);
}

/**
 * Images stand alone. Other files take the width of their name and status,
 * up to the point where the name shortens. Remove stays available to the
 * keyboard and on devices without hover.
 */
export function AttachmentChip({
	attachment: { file, upload },
	locked,
	failureId,
	onRemove,
	onRetry,
}: {
	attachment: ComposerAttachment;
	locked?: boolean;
	/** The explanation below the tray that describes this file's actions. */
	failureId?: string;
	onRemove: () => void;
	onRetry: () => void;
}) {
	const look = classifyFileLook(file);
	const status = (
		<UploadStatus file={file} upload={upload} failureId={failureId} onRetry={onRetry} />
	);
	return (
		<li
			className="group/file relative h-20 max-w-full shrink-0 scroll-m-2 pt-1"
			onFocus={(event) => {
				// A partly visible button can get keyboard focus with its filename still off screen.
				if (event.target.matches(":focus-visible")) {
					event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
				}
			}}
		>
			{look === "image" && file instanceof File ? (
				<Surface border radius="xl" className="relative aspect-square h-full overflow-hidden">
					{upload.state === "tooLarge" || upload.state === "failed" ? (
						<Stack align="center" justify="center" gap={1} className="h-full">
							<Text tone="destructive">
								<CircleAlert aria-hidden size={18} />
							</Text>
							{status}
						</Stack>
					) : (
						<>
							<ImageThumbnail file={file} />
							{upload.state === "uploading" && (
								<Surface padding={1} className="absolute inset-x-0 bottom-0">
									{status}
								</Surface>
							)}
						</>
					)}
				</Surface>
			) : (
				<DocumentPreview name={file.name} look={look === "image" ? "other" : look}>
					{status}
				</DocumentPreview>
			)}
			<Surface
				radius="xl"
				className="absolute top-0 -right-1 z-1 flex [@media(hover:hover)]:group-[:not(:hover)]/file:not-focus-within:sr-only"
			>
				<IconButton
					label={`Remove ${file.name}`}
					disabled={locked}
					side="top"
					size="icon-xs"
					variant="outline"
					aria-describedby={failureId}
					data-remove-chip
					onMouseDown={(event) => event.preventDefault()}
					onClick={onRemove}
				>
					<X aria-hidden />
				</IconButton>
			</Surface>
		</li>
	);
}

function DocumentPreview({
	name,
	look,
	children,
}: {
	name: string;
	look: Exclude<FileLook, "image">;
	children: ReactNode;
}) {
	const extension = parseExtension(name);
	const title = extension ? name.slice(0, name.lastIndexOf(".")) : name;
	const Icon = look === "pdf" ? FileText : look === "sheet" ? FileSpreadsheet : FileIcon;
	return (
		<Surface
			variant="muted"
			radius="xl"
			padding={{ x: 3 }}
			className="h-full max-w-72 max-sm:max-w-60"
		>
			<Row gap={3} className="h-full">
				<Surface border radius="sm" className="h-14 w-12 shrink-0">
					<Stack align="center" justify="center" gap={1} className="h-full">
						<Text tone="muted">
							<Icon aria-hidden size={22} strokeWidth={1.5} />
						</Text>
						{extension && (
							<Text size="xs" tone="muted" className="max-w-full truncate">
								{extension.toUpperCase()}
							</Text>
						)}
					</Stack>
				</Surface>
				<Stack gap={0.5} align="start" className="mr-1 min-w-0">
					<Tooltip>
						<TooltipTrigger
							render={
								<Text size="sm" className="max-w-full">
									<MiddleTruncated text={title} className="overflow-hidden *:whitespace-pre" />
								</Text>
							}
						/>
						{/* Clear the remove button at the top of the file. */}
						<TooltipContent sideOffset={24} className="wrap-anywhere">
							{name}
						</TooltipContent>
					</Tooltip>
					{children}
				</Stack>
			</Row>
		</Surface>
	);
}

function UploadStatus({
	file,
	upload,
	failureId,
	onRetry,
}: {
	file: Pick<File, "name">;
	upload: AttachmentUpload;
	failureId?: string;
	onRetry: () => void;
}) {
	if (upload.state === "uploading") {
		const percent = Math.round(upload.progress * 100);
		return (
			<Row gap={1} className="w-full">
				<Progress
					aria-label={`Uploading ${file.name}`}
					value={percent}
					className="min-w-6 flex-1"
				/>
				<Text size="xs" tone="muted" tabularNumbers>
					{percent}%
				</Text>
			</Row>
		);
	}
	if (upload.state === "failed" && upload.retryable) {
		return (
			<Button
				variant="outline"
				size="xs"
				aria-label={`Retry ${file.name}`}
				aria-describedby={failureId}
				onMouseDown={(event) => event.preventDefault()}
				onClick={onRetry}
			>
				<RotateCcw aria-hidden />
				Retry
			</Button>
		);
	}
	if (upload.state === "failed" || upload.state === "tooLarge") {
		return (
			<Text size="xs" tone="destructive">
				{upload.state === "tooLarge" ? "Too large" : "Can't upload"}
			</Text>
		);
	}
	return (
		<Text size="xs" tone="muted">
			{upload.state === "queued" ? "Ready to send" : fileSizeLabel(upload.attachment.size)}
		</Text>
	);
}

/** Keep the local image URL only while the preview is mounted. */
function ImageThumbnail({ file }: { file: File }) {
	const [address, setAddress] = useState<string>();
	const [broken, setBroken] = useState(false);
	useEffect(() => {
		const created = URL.createObjectURL(file);
		setAddress(created);
		return () => URL.revokeObjectURL(created);
	}, [file]);
	if (broken) {
		return (
			<Stack gap={1} align="center" justify="center" className="mx-1 h-full">
				<FileIcon aria-hidden size={18} />
				<Text size="xs" className="max-w-full">
					<MiddleTruncated text={file.name} className="overflow-hidden" />
				</Text>
			</Stack>
		);
	}
	return (
		<img
			src={address}
			alt=""
			className="size-full object-contain"
			onError={() => setBroken(true)}
		/>
	);
}
