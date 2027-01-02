import { Upload20 } from "@nitric/suga-icons";
import { MAX_ATTACHMENT_MEGABYTES, MAX_ATTACHMENTS_PER_MESSAGE } from "@sugabots/contracts";
import { cn } from "cn";
import { type DragEvent, type ReactNode, useRef, useState } from "react";
import type { UploadSelection } from "@/lib/project-file-uploads.ts";
import { Text } from "@/ui/primitives/typography.tsx";

/** The browser only lets us take the entries while the drop event is being handled. */
function droppedFiles(data: DataTransfer): UploadSelection {
	const items = Array.from(data.items ?? []).filter((item) => item.kind === "file");
	if (!items.length) return Array.from(data.files);
	return items.flatMap((item) => item.webkitGetAsEntry?.() ?? item.getAsFile() ?? []);
}

type DropAction =
	| { uploadTo?: undefined; onDropFiles: ((files: File[]) => void) | undefined }
	| {
			/** In Files, name the destination and let the page read whole folders from the drop. */
			uploadTo: string;
			onDropFiles: ((files: UploadSelection) => void) | undefined;
	  };

/**
 * Accept attachments over a chat or files and folders over a Files page.
 * Without a handler the browser still won't open dropped files.
 */
export function FileDropTarget({
	className,
	children,
	onDropFiles,
	uploadTo,
}: DropAction & {
	className?: string;
	children: ReactNode;
}) {
	const [filesOver, setFilesOver] = useState(false);
	// Entering a child leaves its parent, so the area is left only once every enter has its leave.
	const enters = useRef(0);
	const hasFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: dropping is a shortcut for the keyboard-accessible file pickers.
		<div
			className={cn("relative", className)}
			onDragEnter={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				enters.current += 1;
				setFilesOver(true);
			}}
			onDragOver={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				event.dataTransfer.dropEffect = onDropFiles ? "copy" : "none";
			}}
			onDragLeave={(event) => {
				if (!hasFiles(event)) return;
				enters.current = Math.max(0, enters.current - 1);
				if (enters.current === 0) setFilesOver(false);
			}}
			onDrop={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				enters.current = 0;
				setFilesOver(false);
				if (!onDropFiles) return;
				if (uploadTo !== undefined) return onDropFiles(droppedFiles(event.dataTransfer));
				const files = [...event.dataTransfer.files];
				if (files.length > 0) onDropFiles(files);
			}}
		>
			{children}
			{onDropFiles && filesOver && (
				<div
					aria-hidden
					className="pointer-events-none absolute inset-0 z-40 flex bg-background/80 px-5 pt-4 pb-10"
				>
					<div className="flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border-2 border-ring border-dashed bg-muted/70 px-4 text-center">
						<span className="mb-1 grid size-12 place-items-center rounded-xl bg-primary text-primary-foreground">
							<Upload20 />
						</span>
						<Text size="base" weight="semibold" tone="foreground" className="wrap-anywhere">
							{uploadTo ? `Drop files and folders into ${uploadTo}` : "Drop files to attach"}
						</Text>
						<Text size="xs" tone="muted">
							{uploadTo
								? `Up to ${MAX_ATTACHMENT_MEGABYTES} MB per file`
								: `Up to ${MAX_ATTACHMENTS_PER_MESSAGE} files, ${MAX_ATTACHMENT_MEGABYTES} MB each`}
						</Text>
					</div>
				</div>
			)}
		</div>
	);
}
