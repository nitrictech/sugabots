import { Upload20 } from "@nitric/suga-icons";
import { MAX_ATTACHMENT_MEGABYTES, MAX_ATTACHMENTS_PER_MESSAGE } from "@sugabots/contracts";
import { cn } from "cn";
import { type DragEvent, type ReactNode, useRef, useState } from "react";

/**
 * An area that takes files dragged onto it from the computer, such as the
 * whole chat below its header, so a drop that misses the composer still lands.
 * While files are over it, a veil across it says they can be dropped.
 */
export function FileDropTarget({
	onDropFiles,
	className,
	children,
}: {
	onDropFiles: ((files: File[]) => void) | undefined;
	className?: string;
	children: ReactNode;
}) {
	const [filesOver, setFilesOver] = useState(false);
	// Entering a child leaves its parent, so the area is left only once every enter has its leave.
	const enters = useRef(0);
	// Drops in a dialog portal belong to its editor, never the chat underneath.
	const hasFiles = (event: DragEvent) =>
		event.dataTransfer.types.includes("Files") &&
		event.currentTarget.contains(event.target as Node);

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: dropping is a pointer shortcut; the composer's + and paste attach the same files from a keyboard.
		<div
			className={cn("relative", className)}
			onDragEnter={(event) => {
				if (!hasFiles(event)) return;
				event.preventDefault();
				enters.current += 1;
				setFilesOver(true);
			}}
			onDragOver={(event) => {
				// Keep the browser from opening a dropped file over a send in progress.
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
				const files = [...event.dataTransfer.files];
				if (files.length > 0) onDropFiles?.(files);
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
						<span className="font-semibold text-base text-foreground">Drop files to attach</span>
						<span className="text-xs text-muted-foreground">
							Up to {MAX_ATTACHMENTS_PER_MESSAGE} files, {MAX_ATTACHMENT_MEGABYTES} MB each
						</span>
					</div>
				</div>
			)}
		</div>
	);
}
