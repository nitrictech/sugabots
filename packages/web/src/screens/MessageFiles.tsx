import {
	ChevronLeft,
	ChevronRight,
	Download,
	File as FileIcon,
	FileSpreadsheet,
	FileText,
} from "@nitric/suga-icons";
import type { FilePart } from "@sugabots/contracts";
import { cn } from "cn";
import { type KeyboardEvent, type ReactNode, useRef, useState } from "react";
import {
	classifyFileLook,
	type FileLook,
	fileSizeLabel,
	parseExtension,
} from "@/lib/file-looks.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { CloseButton } from "@/ui/patterns/close-button.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogTitle,
	DialogTrigger,
} from "@/ui/primitives/dialog.tsx";
import { FileRow } from "@/ui/primitives/file-row.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { IconTile } from "@/ui/primitives/icon-tile.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { MiddleTruncated } from "@/ui/primitives/middle-truncated.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";

/**
 * Where an attached file is served, or undefined while it can't be yet, as
 * for a message still being sent.
 */
export type FileUrlOf = (fileId: string) => string | undefined;

/**
 * The files on a message, a member's or a bot's reply, under its words: its
 * images as pictures, each opening full size over the chat, then every other
 * file as a chip to open or download. A file not served yet shows without a link.
 */
export function MessageFiles({
	files,
	fileUrl,
	onOpen,
}: {
	files: readonly FilePart[];
	fileUrl: FileUrlOf;
	/** Open the latest version beside the chat. */
	onOpen?: (fileId: string) => void;
}) {
	const images = files.filter((file) => classifyFilePart(file) === "image");
	const others = files.filter((file) => classifyFilePart(file) !== "image");
	return (
		<div className="flex w-full flex-col items-start gap-1.5 pt-1.5">
			{images.length > 0 && <ImageGrid images={images} fileUrl={fileUrl} />}
			{others.length > 0 && (
				<ul className="m-0 flex w-full list-none flex-col gap-1.5 p-0 sm:flex-row sm:flex-wrap">
					{others.map((file) => (
						<li key={file.id} className="w-full sm:w-72">
							<FileChip file={file} url={fileUrl(file.id)} onOpen={onOpen} />
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function classifyFilePart(file: FilePart): FileLook {
	return classifyFileLook({ name: file.name, type: file.contentType });
}

/**
 * One image in a 4:3 frame up to 360 by 270, two side by side, or three to a
 * row, each tile 4:3 and the grid no wider than the chat it is in. Every image
 * is shown. Tiles keep their size before their images load, so the chat
 * doesn't move as they arrive.
 */
function ImageGrid({ images, fileUrl }: { images: readonly FilePart[]; fileUrl: FileUrlOf }) {
	const served = images.flatMap((file) => {
		const url = fileUrl(file.id);
		return url ? [{ file, url }] : [];
	});
	const [openedIndex, setOpenedIndex] = useState(0);
	const tileFor = (file: FilePart, fit: "cover" | "contain") => {
		const index = served.findIndex((image) => image.file.id === file.id);
		return (
			<ImageTile
				file={file}
				url={served[index]?.url}
				fit={fit}
				onOpen={() => setOpenedIndex(index)}
			/>
		);
	};
	const [only] = images;
	return (
		<Dialog>
			{images.length === 1 && only ? (
				<div className="aspect-4/3 w-full max-w-96">{tileFor(only, "contain")}</div>
			) : (
				<ul
					className={cn(
						"m-0 grid w-full list-none gap-1 p-0",
						images.length === 2 ? "max-w-80 grid-cols-2" : "max-w-image-grid-3 grid-cols-3",
					)}
				>
					{images.map((file) => (
						<li key={file.id} className="aspect-4/3">
							{tileFor(file, "cover")}
						</li>
					))}
				</ul>
			)}
			<ImageViewer images={served} index={openedIndex} onStep={setOpenedIndex} />
		</Dialog>
	);
}

/**
 * An image filling its frame, opening the viewer at it, with a download
 * button over its corner while it's hovered or focused. One the browser can't
 * draw, or not served yet, shows its name and a file icon instead.
 */
function ImageTile({
	file,
	url,
	fit,
	onOpen,
}: {
	file: FilePart;
	url: string | undefined;
	fit: "cover" | "contain";
	onOpen: () => void;
}) {
	const [undrawable, setUndrawable] = useState(false);
	const frame =
		"flex size-full items-center justify-center overflow-hidden rounded-lg border border-border bg-muted";
	const standIn = (
		<span className="flex min-w-0 flex-col items-center gap-1 px-2 text-muted-foreground">
			<FileIcon aria-hidden />
			<MiddleTruncated text={file.name} className="max-w-full text-xs" />
		</span>
	);
	if (!url) return <div className={frame}>{standIn}</div>;
	return (
		<div className="group relative size-full">
			<DialogTrigger
				aria-label={`Open ${file.name}`}
				onClick={onOpen}
				className={cn(frame, "focus-ring cursor-zoom-in")}
			>
				{undrawable ? (
					standIn
				) : (
					<img
						src={url}
						// The button names the image, so the picture isn't named twice.
						alt=""
						loading="lazy"
						onError={() => setUndrawable(true)}
						className={cn("block size-full", fit === "cover" ? "object-cover" : "object-contain")}
					/>
				)}
			</DialogTrigger>
			<DownloadButton
				file={file}
				url={url}
				// Filled, to show over whatever the picture is.
				variant="secondary"
				className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 pointer-coarse:size-11 pointer-coarse:[&_svg]:size-5"
			/>
		</div>
	);
}

/**
 * One of the message's images as large as the window allows, over the chat,
 * with its name and a way to download it. With more than one, arrows and the
 * left and right keys step through them, from the last back round to the first.
 */
function ImageViewer({
	images,
	index,
	onStep,
}: {
	images: readonly { file: FilePart; url: string }[];
	index: number;
	onStep: (index: number) => void;
}) {
	// Focus starts on the picture, not the first button, whose tooltip would
	// otherwise open and take the first Escape.
	const picture = useRef<HTMLDivElement>(null);
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const shown = images[index];
	if (!shown) return null;
	const { file, url } = shown;
	const showPrevious = () => onStep((index - 1 + images.length) % images.length);
	const showNext = () => onStep((index + 1) % images.length);
	const stepWithArrowKeys = (event: KeyboardEvent<HTMLDivElement>) => {
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
		event.preventDefault();
		if (event.key === "ArrowLeft") showPrevious();
		else showNext();
	};
	return (
		<DialogContent
			initialFocus={picture}
			showCloseButton={false}
			onKeyDown={stepWithArrowKeys}
			// Stretched to its insets, rather than as tall as the picture: on a phone, the picture
			// alone on black across the whole screen, as a phone's own photos open.
			className={cn(
				"inset-0 flex h-auto w-auto max-w-none translate-x-0 translate-y-0 flex-col gap-3 p-3 sm:max-w-none md:inset-10 max-md:gap-0 max-md:rounded-none max-md:bg-black max-md:px-0 max-md:pt-safe-or-3 max-md:pb-safe-or-4",
				phone && "dark",
			)}
		>
			{/* On a phone, × at the left and Download at the right, the name between them. */}
			<div className="flex items-center gap-2 pl-1 max-md:gap-3 max-md:px-4">
				<DialogTitle className="flex min-w-0 flex-1 items-center gap-2 max-md:order-2 max-md:flex-col max-md:gap-0.5 max-md:text-center max-md:text-sm">
					<MiddleTruncated
						text={file.name}
						className="flex-1 max-md:max-w-full max-md:justify-center"
					/>
					{images.length > 1 && (
						<span className="shrink-0 font-normal text-muted-foreground text-xs tabular-nums">
							{index + 1} of {images.length}
						</span>
					)}
				</DialogTitle>
				<DownloadButton file={file} url={url} floatsOnPhone className="max-md:order-3" />
				<CloseButton render={<DialogClose />} className="max-md:order-1" />
			</div>
			<div
				ref={picture}
				tabIndex={-1}
				className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-lg bg-muted outline-none max-md:mt-3 max-md:rounded-none max-md:bg-transparent"
			>
				{/* Keyed so an image that couldn't be drawn doesn't mark the next one. */}
				<ViewerPicture key={file.id} file={file} url={url} />
				{images.length > 1 && (
					<>
						<IconButton
							label="Previous image"
							floatsOnPhone
							onClick={showPrevious}
							className="absolute left-3"
						>
							<ChevronLeft aria-hidden />
						</IconButton>
						<IconButton
							label="Next image"
							floatsOnPhone
							onClick={showNext}
							className="absolute right-3"
						>
							<ChevronRight aria-hidden />
						</IconButton>
					</>
				)}
			</div>
		</DialogContent>
	);
}

/** The image itself, or, if the browser can't draw it, a note to download it instead. */
function ViewerPicture({ file, url }: { file: FilePart; url: string }) {
	const [undrawable, setUndrawable] = useState(false);
	if (undrawable) {
		return (
			<p className="m-0 px-4 text-center text-muted-foreground text-xs">
				This picture can't be shown here. Download it to open it.
			</p>
		);
	}
	return (
		<img
			src={url}
			alt={file.name}
			onError={() => setUndrawable(true)}
			className="block max-h-full max-w-full object-contain"
		/>
	);
}

/** Downloads the file under its own name. */
function DownloadButton({
	file,
	url,
	variant,
	floatsOnPhone,
	className,
}: {
	file: FilePart;
	url: string;
	variant?: "secondary";
	floatsOnPhone?: boolean;
	className?: string;
}) {
	return (
		<IconButton
			label={`Download ${file.name}`}
			variant={variant}
			floatsOnPhone={floatsOnPhone}
			className={className}
			render={<a href={url} download={file.name} />}
		>
			<Download aria-hidden />
		</IconButton>
	);
}

/** A file that isn't a picture: its kind, name and size, and a way to download it once it can be. */
function FileChip({
	file,
	url,
	onOpen,
}: {
	file: FilePart;
	url: string | undefined;
	onOpen?: (fileId: string) => void;
}) {
	const extension = parseExtension(file.name).toUpperCase();
	return (
		<FileRow
			look="card"
			className="w-full pr-2"
			icon={
				<IconTile size="md" tone="tile">
					<FileLookIcon look={classifyFilePart(file)} />
				</IconTile>
			}
			title={<MiddleTruncated text={file.name} />}
			subtitle={<SpacedText parts={[extension, fileSizeLabel(file.size)]} />}
			trailing={
				url && (
					<Row gap={1}>
						<DownloadButton file={file} url={url} />
						{onOpen && (
							<IconButton label={`Open ${file.name}`} onClick={() => onOpen(file.id)}>
								<ChevronRight aria-hidden />
							</IconButton>
						)}
					</Row>
				)
			}
		/>
	);
}

function FileLookIcon({ look }: { look: FileLook }): ReactNode {
	if (look === "pdf") return <FileText aria-hidden />;
	if (look === "sheet") return <FileSpreadsheet aria-hidden />;
	return <FileIcon aria-hidden />;
}
