import { FileText, FileUp, FolderOpen, Presentation, Upload } from "@nitric/suga-icons";
import type { LiveFileKind } from "@sugabots/contracts";
import { type ChangeEvent, type ReactNode, useRef } from "react";
import {
	type UploadSelection,
	type UploadStatus,
	useProjectFileUploads,
} from "@/lib/project-file-uploads.ts";
import { ownerName, type ResourceOwner, resourceProjectId } from "@/lib/resource-owner.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { usePageMenu } from "@/ui/primitives/page-actions.tsx";
import { Progress } from "@/ui/primitives/progress.tsx";
import { FileDropTarget } from "./FileDropTarget.tsx";

export interface NewFileProps {
	creating?: boolean;
	create: (source: LiveFileKind | File) => void;
	clearError?: () => void;
}

/** Keep the directory as children so saving each file doesn't redraw every row. */
export function FileListActions({
	owner,
	newFile,
	dialogOpen,
	clearFilter,
	children,
}: {
	owner: ResourceOwner;
	newFile?: NewFileProps;
	dialogOpen?: boolean;
	clearFilter: () => void;
	children: ReactNode;
}) {
	const { upload, status } = useProjectFileUploads(resourceProjectId(owner));
	const uploading = status?.pending;
	const canUpload = newFile && !newFile.creating && !dialogOpen;
	const menu = usePageMenu();
	const importPicker = useRef<HTMLInputElement>(null);
	const files = useRef<HTMLInputElement>(null);
	const folders = useRef<HTMLInputElement>(null);
	function addFiles(selection: UploadSelection) {
		if (!canUpload || !selection.length) return;
		clearFilter();
		newFile.clearError?.();
		void upload(selection);
	}
	function uploadSelection(event: ChangeEvent<HTMLInputElement>) {
		const selection = Array.from(event.currentTarget.files ?? []);
		event.currentTarget.value = "";
		addFiles(selection);
	}
	const content = newFile ? (
		<>
			<DropdownMenu {...menu}>
				{children}
				<DropdownMenuContent align="end" className="w-auto">
					<DropdownMenuItem disabled={uploading} onClick={() => newFile.create("markdown")}>
						<FileText aria-hidden /> Document
					</DropdownMenuItem>
					<DropdownMenuItem disabled={uploading} onClick={() => newFile.create("slides")}>
						<Presentation aria-hidden /> Slide deck
					</DropdownMenuItem>
					<DropdownMenuItem disabled={uploading} onClick={() => importPicker.current?.click()}>
						<FileUp aria-hidden /> Import
					</DropdownMenuItem>
					<DropdownMenuSeparator />
					<DropdownMenuItem onClick={() => files.current?.click()}>
						<Upload aria-hidden /> Upload files
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => folders.current?.click()}>
						<FolderOpen aria-hidden /> Upload folders
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Input
				type="file"
				ref={files}
				aria-label="Files to upload"
				multiple
				hidden
				onChange={uploadSelection}
			/>
			<Input
				type="file"
				ref={folders}
				aria-label="Folders to upload"
				webkitdirectory=""
				multiple
				hidden
				onChange={uploadSelection}
			/>
			<Input
				type="file"
				ref={importPicker}
				aria-label="Word, PowerPoint or Markdown file"
				accept=".docx,.pptx,.md,.markdown"
				hidden
				onChange={(event) => {
					const source = event.currentTarget.files?.[0];
					event.currentTarget.value = "";
					if (source) newFile.create(source);
				}}
			/>
		</>
	) : (
		children
	);
	return (
		<FileDropTarget
			className="flex min-h-0 min-w-0 flex-1 flex-col"
			uploadTo={ownerName(owner)}
			onDropFiles={canUpload ? addFiles : undefined}
		>
			{content}
			{status && <UploadNotice status={status} />}
		</FileDropTarget>
	);
}

function uploadSummary(status: UploadStatus) {
	const { saved, total } = status;
	if (status.pending) {
		if (!total) return "Reading folders…";
		if (total === 1) return "Uploading 1 file…";
		return `Uploading files… ${saved} of ${total} saved`;
	}
	if (status.canceled) return "Upload canceled. Files already saved stay in the list.";
	const uploaded = `Uploaded ${saved} ${saved === 1 ? "file" : "files"}`;
	if (status.errors.length)
		return saved ? `${uploaded}. ${status.errors.length} failed.` : "Upload failed";
	return total ? uploaded : "No files found in the selected folders.";
}

/** Keep progress and any failures visible even when the list is scrolled down. */
function UploadNotice({ status }: { status: UploadStatus }) {
	const failed = !status.pending && status.errors.length > 0;
	return (
		// The directory already leaves room below its list for the phone's tab bar.
		<div className="mx-auto w-full max-w-3xl px-4 py-3 max-md:relative max-md:bottom-(--tab-bar-space)">
			<Alert role={failed ? "alert" : "status"} variant={failed ? "destructive" : "default"}>
				<Row justify="between" gap={2}>
					<AlertTitle>{uploadSummary(status)}</AlertTitle>
					<Button
						variant="ghost"
						size="sm"
						onClick={status.pending ? status.cancel : status.dismiss}
					>
						{status.pending ? "Cancel" : "Dismiss"}
					</Button>
				</Row>
				{status.pending && (
					<AlertDescription>Leaving Files cancels the remaining uploads.</AlertDescription>
				)}
				{status.pending && status.total > 0 && (
					<Progress aria-label="Upload progress" value={status.progress} max={status.total} />
				)}
				{failed && (
					<AlertDescription
						role="region"
						aria-label="Upload errors"
						tabIndex={0}
						className="max-h-32 overflow-y-auto whitespace-pre-line wrap-anywhere"
					>
						{status.errors.join("\n")}
					</AlertDescription>
				)}
			</Alert>
		</div>
	);
}
