import { Popover } from "@base-ui/react/popover";
import {
	type FileAuthor,
	isEditedLive,
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type ListedMessageFile,
	type ListedWrittenFile,
	type WrittenFile,
	type WrittenFileKind,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import {
	Check,
	ChevronDown,
	FileCode,
	FileText,
	History,
	Maximize2,
	MessageSquare,
	Minimize2,
	Paperclip,
	Play,
	Trash2,
	Upload,
} from "lucide-react";
import { createContext, type ReactNode, Suspense, useContext, useRef, useState } from "react";
import { chatFileUrl } from "@/lib/chat-files.ts";
import { API_DID_NOT_ANSWER, failureMessage } from "@/lib/failure.ts";
import { fileSizeLabel } from "@/lib/file-looks.ts";
import { useCreateFile, useDeleteFile, useFile, useFiles, useFileVersions } from "@/lib/files.ts";
import { formatListTime, formatTimeAfterVerb } from "@/lib/list-time.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import {
	OwnerLink,
	ownerLinkOptions,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { useSidebarHiddenBesideChat } from "@/lib/sidebar-hidden.tsx";
import { lazyNamed } from "@/routes/lazy-screen.tsx";
import { CrumbSeparator, OwnerCrumb, OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import { Page } from "@/shell/Page.tsx";
import { type CloseStage, Stage } from "@/shell/Stage.tsx";
import { useLeave } from "@/ui/back-button.tsx";
import { buttonStyles } from "@/ui/button.tsx";
import { DeleteDialog } from "@/ui/delete-dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { EmptyState } from "@/ui/empty-state.tsx";
import { FileRow } from "@/ui/file-row.tsx";
import { iconButtonClassName } from "@/ui/icon-button.tsx";
import { IconTile } from "@/ui/icon-tile.tsx";
import { MoreMenu } from "@/ui/more-menu.tsx";
import { PopoverContent } from "@/ui/popover.tsx";
import { Tooltip } from "@/ui/tooltip.tsx";
import { type ExportOption, FileShare } from "./FileShare.tsx";
import { FILE_KINDS, LoadOutsideRunPage } from "./file-kinds.tsx";
import type { FileImport, Present } from "./live-editor.tsx";
import { NewFile } from "./NewFile.tsx";

type Loading = "loading" | "failed";

/** Where `owner`'s files, or one of them at `version`, are, as an address. */
function useFileHref() {
	const router = useRouter();
	return (owner: ResourceOwner, fileId?: string, version?: number) =>
		router.buildLocation(
			ownerLinkOptions(owner, fileId ? { page: "file", fileId, version } : { page: "files" }),
		).href;
}

const REMOVED_BOT = "A removed bot";

/** Who wrote a file or a version of one, or that the bot that did is gone. */
function authorName(author: FileAuthor, memberCreated: boolean): string {
	return author?.name ?? (memberCreated ? "A former member" : REMOVED_BOT);
}

/**
 * Lists the owner's files, or opens the selected file at the requested version.
 * Files sent on messages open at their download addresses.
 */
export function FilesPage({
	owner,
	selectedId,
	version,
}: {
	owner: ResourceOwner;
	selectedId?: string;
	version?: number;
}) {
	const projectId = resourceProjectId(owner);
	const { data, error, isError } = useFiles(projectId);
	const create = useCreateFile(projectId);
	const navigate = useNavigate();
	const fileHref = useFileHref();
	const { leaveForPage } = useLeave();
	return (
		<FileListView
			key={selectedId}
			owner={owner}
			files={fileAccessDenied(error) ? "failed" : (data ?? (isError ? "failed" : "loading"))}
			newFile={
				resourcePermissions(owner).editFiles && (
					<NewFile
						compact={Boolean(selectedId)}
						creating={create.isPending ? create.variables.kind : undefined}
						create={(kind) =>
							create.mutate(
								{ kind },
								{ onSuccess: ({ fileId }) => void navigate({ href: fileHref(owner, fileId) }) },
							)
						}
					/>
				)
			}
			createError={create.isError ? failureMessage(create.error) : undefined}
			selectedId={selectedId}
			now={new Date()}
		>
			{selectedId && (
				<FileStage
					key={selectedId}
					owner={owner}
					fileId={selectedId}
					version={version}
					onVersionChange={(version) =>
						void navigate({ href: fileHref(owner, selectedId, version) })
					}
					// Leaving in its place, as a deleted one is left, goes back to the list when that is behind.
					onClose={(how) =>
						how?.replace ? leaveForPage(fileHref(owner)) : void navigate({ href: fileHref(owner) })
					}
				/>
			)}
		</FileListView>
	);
}

interface FileDirectoryProps {
	owner: ResourceOwner;
	files: readonly ListedFile[] | Loading;
	createError?: string;
	selectedId?: string;
	now: Date;
	onSelect?: () => void;
}

const FileBreadcrumbContext = createContext<ReactNode>(null);

function FileBreadcrumb({ owner }: { owner: ResourceOwner }) {
	const sidebarHidden = useSidebarHiddenBesideChat();
	return (
		<nav
			aria-label="Breadcrumb"
			className={cn(
				"hidden min-w-0 max-w-2/5 items-center gap-1.5 md:flex",
				sidebarHidden && "ml-8",
			)}
		>
			<OwnerPageCrumb owner={owner} page="files" />
			<CrumbSeparator />
		</nav>
	);
}

function FileSwitcher({ title, children }: { title?: string; children: ReactNode }) {
	return (
		<Tooltip label="Switch file" closeOnClick>
			<Popover.Trigger
				aria-label={title ? `${title}, switch file` : "Switch file"}
				className="focus-ring flex max-w-full items-center gap-1 rounded-sm px-1 py-1 hover:bg-hover data-popup-open:bg-chip max-md:min-h-11"
			>
				<span className="min-w-0 truncate">{children}</span>
				<ChevronDown aria-hidden size={14} className="shrink-0 text-muted-foreground" />
			</Popover.Trigger>
		</Tooltip>
	);
}

export function FileListView({
	newFile,
	children,
	...directory
}: Omit<FileDirectoryProps, "onSelect"> & { newFile?: ReactNode; children?: ReactNode }) {
	const [open, setOpen] = useState(false);
	const { owner, selectedId } = directory;
	if (!selectedId) {
		return (
			<Page title="Files" parent={<OwnerCrumb owner={owner} />} place={{ kind: "owner", owner }}>
				{newFile}
				<FileDirectory {...directory} />
			</Page>
		);
	}
	return (
		<Popover.Root open={open} onOpenChange={setOpen}>
			<FileBreadcrumbContext value={<FileBreadcrumb owner={owner} />}>
				{children}
			</FileBreadcrumbContext>
			<PopoverContent
				aria-label="Files"
				className="flex max-h-(--available-height) w-header-popover flex-col overflow-hidden rounded-xl"
			>
				<div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
					<h2 className="truncate text-sm font-semibold">{ownerName(owner)} files</h2>
					{newFile}
				</div>
				<div className="min-h-0 overflow-y-auto">
					<FileDirectory {...directory} onSelect={() => setOpen(false)} />
				</div>
				<OwnerLink
					owner={owner}
					to={{ page: "files" }}
					className="focus-ring shrink-0 border-t border-border px-4 py-2.5 text-sm font-medium hover:bg-hover"
				>
					All files
				</OwnerLink>
			</PopoverContent>
		</Popover.Root>
	);
}

function FileDirectory({
	owner,
	files,
	createError,
	selectedId,
	now,
	onSelect,
}: FileDirectoryProps) {
	return (
		<>
			{createError && (
				<p role="alert" className="mx-4 mt-2 text-destructive-text text-xs">
					{createError}
				</p>
			)}
			{files !== "loading" && files !== "failed" && files.length === 0 ? (
				<EmptyState
					title={`No files from ${ownerName(owner)} yet`}
					page={selectedId ? undefined : "fill"}
					icon={<FileText strokeWidth={1.75} />}
				>
					Documents, slide decks and files shared in chats appear here.
				</EmptyState>
			) : (
				<div className={cn("flex flex-col gap-5", selectedId ? "p-2" : "px-4 pt-4 pb-12")}>
					{files === "failed" ? (
						<EmptyState title="Could not load the files">{API_DID_NOT_ANSWER}</EmptyState>
					) : files === "loading" ? (
						<p role="status" className="px-2 py-1 text-sm text-muted-foreground">
							Loading files…
						</p>
					) : (
						byWhen(files, now).map((group) => (
							<section key={group.label} aria-label={group.label} className="flex flex-col gap-0.5">
								<h2 className="m-0 px-2 pb-1.5 font-medium text-subtle-foreground text-xs">
									{group.label}
								</h2>
								<ul className="m-0 flex list-none flex-col gap-0.5 p-0">
									{group.files.map((file) => (
										<li key={file.id}>
											<ListedFileRow
												owner={owner}
												file={file}
												selected={file.id === selectedId}
												now={now}
												onSelect={onSelect}
											/>
										</li>
									))}
								</ul>
							</section>
						))
					)}
				</div>
			)}
		</>
	);
}

/** Written files open in the editor. Message attachments open at their download addresses. */
function ListedFileRow({
	owner,
	file,
	selected,
	now,
	onSelect,
}: {
	owner: ResourceOwner;
	file: ListedFile;
	selected: boolean;
	now: Date;
	onSelect?: () => void;
}) {
	return isMessageFile(file) ? (
		<MessageFileRow file={file} now={now} onSelect={onSelect} />
	) : (
		<WrittenFileRow owner={owner} file={file} selected={selected} now={now} onSelect={onSelect} />
	);
}

/** A file a bot wrote: what kind it is, its title, which version, who made it, and when it last changed. */
function WrittenFileRow({
	owner,
	file,
	selected,
	now,
	onSelect,
}: {
	owner: ResourceOwner;
	file: ListedWrittenFile;
	selected: boolean;
	now: Date;
	onSelect?: () => void;
}) {
	const kind = FILE_KINDS[file.kind];
	return (
		<FileRow
			look="list"
			className={cn(
				"focus-ring transition-colors",
				selected ? "bg-row-selected" : "hover:bg-message-hover",
			)}
			render={
				<OwnerLink
					owner={owner}
					to={{ page: "file", fileId: file.id }}
					aria-current={selected ? "page" : undefined}
					onClick={onSelect}
				/>
			}
			icon={
				<IconTile size="md">
					<kind.Icon size={16} strokeWidth={1.75} />
				</IconTile>
			}
			title={file.title}
			subtitle={[
				kind.label,
				`v${file.version}`,
				authorName(file.createdBy, file.chatId === null),
			].join(", ")}
			trailing={<ListTime at={file.updatedAt} now={now} />}
		/>
	);
}

/**
 * A file sent on a message: its name, size, who sent it and when. It opens
 * where the chat serves it, as the message's own link does.
 */
function MessageFileRow({
	file,
	now,
	onSelect,
}: {
	file: ListedMessageFile;
	now: Date;
	onSelect?: () => void;
}) {
	const author = file.author ?? (file.kind === "attachment" ? "Someone who left" : REMOVED_BOT);
	return (
		<FileRow
			look="list"
			className="focus-ring transition-colors hover:bg-message-hover"
			render={
				<a
					href={chatFileUrl(file.chatId, file.id)}
					target="_blank"
					rel="noreferrer"
					onClick={onSelect}
				/>
			}
			icon={
				<IconTile size="md">
					<Paperclip size={16} strokeWidth={1.75} />
				</IconTile>
			}
			title={file.name}
			subtitle={[fileSizeLabel(file.size), author].join(", ")}
			trailing={<ListTime at={file.updatedAt} now={now} />}
		/>
	);
}

/**
 * A file opened large, at its current version or the one `version` names.
 * Those who may delete it can, which closes it.
 */
export function FileStage({
	owner,
	besideChatId,
	fileId,
	version,
	onVersionChange,
	onClose,
}: {
	owner: ResourceOwner;
	besideChatId?: string;
	fileId: string;
	version: number | undefined;
	/** `undefined` for the current version. */
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
}) {
	const breadcrumb = useContext(FileBreadcrumbContext);
	const shown = useFile(fileId, version);
	const versions = useFileVersions(fileId);
	const ownerFiles = useFiles(resourceProjectId(owner));
	const remove = useDeleteFile();
	const { member, error: sessionError } = useSession();
	const mayDelete = resourcePermissions(owner).deleteFiles;
	// A file another project keeps is not shown here, where its link and Delete would be this owner's.
	const ownersFile = ownerFiles.data?.find((file) => file.id === fileId);
	const notOwners = ownerFiles.isSuccess && !ownersFile && !ownerFiles.isFetching;
	const hidden = notOwners || fileAccessDenied(ownerFiles.error) || fileAccessDenied(shown.error);
	const loadFailed = (ownerFiles.isError && !ownersFile) || (shown.isError && !shown.data);
	async function deleteFile() {
		try {
			await remove.mutateAsync(fileId);
		} catch {
			return;
		}
		// In the deleted file's place, so Back doesn't return to it.
		onClose({ replace: true });
	}
	const view = {
		owner,
		versions: versions.data ?? [],
		now: new Date(),
		onVersionChange,
		onClose,
		deletion: mayDelete
			? {
					pending: remove.isPending,
					error: remove.error ? failureMessage(remove.error) : undefined,
					onDelete: deleteFile,
				}
			: undefined,
	};
	if (hidden || loadFailed) {
		return (
			<Stage
				label="File"
				navigation={breadcrumb}
				icon={null}
				title={breadcrumb && <FileSwitcher>File</FileSwitcher>}
				onClose={onClose}
			>
				<EmptyState title={hidden ? "No such file here" : "Could not load file"}>
					{hidden ? "It may have been removed or you may have lost access." : API_DID_NOT_ANSWER}
				</EmptyState>
			</Stage>
		);
	}
	if (!ownersFile || !shown.data) {
		const summary = ownersFile && !isMessageFile(ownersFile) ? ownersFile : undefined;
		return (
			<LoadingFileStage
				summary={summary}
				editing={Boolean(
					member &&
						summary &&
						isEditedLive(summary) &&
						(version ?? summary.version) === summary.version,
				)}
				canDelete={mayDelete}
				onClose={onClose}
			/>
		);
	}
	const file = shown.data;
	// A live file's current version is edited where it is read, by any member who reaches it,
	// as the API lets them; an earlier version is only read.
	if (isEditedLive(file) && file.shownVersion.number === file.version) {
		if (member === undefined && !sessionError)
			return <FileStageView {...view} file={file} openingEditor />;
		if (!member) return <FileStageView {...view} file={file} />;
		return (
			<Suspense fallback={<FileStageView {...view} file={file} openingEditor />}>
				<LiveFileStage {...view} file={file} as={member} besideChatId={besideChatId} />
			</Suspense>
		);
	}
	return <FileStageView {...view} file={file} />;
}

function fileAccessDenied(error: unknown) {
	return (
		isApiFailure(error) &&
		(error._tag === "Unauthorized" || error._tag === "Forbidden" || error._tag === "NotFound")
	);
}

/*
 * The editors' libraries are a large part of the app that only a file edited
 * live needs, so they load with the first one opened.
 */
const LiveFileStage = lazyNamed(
	() => import("./LiveFileStage.tsx").then(({ LiveFileStage }) => ({ LiveFileStage })),
	"LiveFileStage",
);

function LoadingFileStage({
	summary,
	editing,
	canDelete,
	onClose,
}: {
	summary?: ListedWrittenFile;
	editing: boolean;
	canDelete: boolean;
	onClose: CloseStage;
}) {
	return (
		<FileStageFrame
			file={summary}
			editing={editing}
			byline={summary && !editing && <FileSkeleton className="my-1 block h-2 w-20" />}
			primaryAction={
				editing ? (
					<FileSkeleton className="h-7 w-16" />
				) : (
					<FileSkeleton className="h-7 w-12 max-md:h-11 max-md:rounded-full" />
				)
			}
			share={<FileSkeleton className="h-7 w-16 max-md:h-11 max-md:rounded-full" />}
			more={
				(editing || canDelete) && (
					<FileSkeleton className="size-8 max-md:size-11 max-md:rounded-full" />
				)
			}
			onClose={onClose}
		>
			<span role="status" className="sr-only">
				Loading file
			</span>
			<FileContentSkeleton kind={summary?.kind} />
		</FileStageFrame>
	);
}

function FileContentSkeleton({ kind }: { kind?: WrittenFile["kind"] }) {
	return (
		<div
			aria-hidden
			className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden rounded-xl border border-border bg-list p-6"
		>
			{kind === "slides" ? (
				<FileSkeleton className="mx-auto aspect-video w-full max-w-slide" />
			) : (
				<>
					<FileSkeleton className="mb-2 h-4 w-1/3" />
					<FileSkeleton className="h-2 w-3/4" />
					<FileSkeleton className="h-2 w-1/2" />
				</>
			)}
		</div>
	);
}

function FileSkeleton({ className }: { className: string }) {
	return (
		<span aria-hidden className={cn("rounded-sm bg-chip motion-safe:animate-pulse", className)} />
	);
}

const DELETE_DESCRIPTION =
	"Every version goes with it, for everyone. Replies that showed it keep only its name. This can't be undone.";

/** Deleting what is shown, for those who may. */
export interface Deletion {
	pending: boolean;
	error?: string;
	onDelete: () => void;
}

/**
 * What the stage shows of a file being edited live, in place of its content.
 * Who wrote each version and when moves into the More menu with the
 * versions, so the bar holds only what is used while writing.
 */
export interface LiveEditingView {
	openChat?: () => void;
	/** The editor, shown in place of the file's content. */
	editor: ReactNode;
	/** Who else has the file open, first among its controls. */
	presence: ReactNode;
	/** Whether what is being edited is saved, after the title. */
	status: ReactNode;
	officeFile: OfficeFile;
	/** Presents the deck once its editor is ready. */
	present?: Present;
}

/**
 * What is being edited as the file of the office app made for its kind, a
 * Word document for a markdown file and a PowerPoint file for a deck: saved
 * as one, which the API builds from the live document, and replaced with
 * one's content once the editor is up.
 */
export interface OfficeFile {
	/** Saving it as one, and a deck as a PDF too, each a row of Share's exports. */
	exports: readonly ExportOption[];
	/** What the More menu's item that replaces it with a file's content says. */
	importLabel: string;
	/** The files that item's picker offers. */
	accept: string;
	/** Without it, as until the editor is up, there is nothing to import into. */
	onImport: FileImport | undefined;
}

/** The file each kind is kept as, as an export says it. */
const KEPT_AS: Record<WrittenFileKind, Omit<ExportOption, "onSave">> = {
	markdown: { label: "Markdown", description: "Plain-text .md file", Icon: FileCode },
	slides: { label: "HTML", description: "The deck's slides as an .html file", Icon: FileCode },
	html: { label: "Web page", description: ".html file that opens in a browser", Icon: FileText },
};

export function FileStageView({
	owner,
	file,
	versions,
	now,
	onVersionChange,
	onClose,
	live,
	openingEditor,
	notice,
	deletion,
}: {
	owner: ResourceOwner;
	file: WrittenFile;
	/** Newest first. */
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
	/** Without it, the file is read, at the version shown. */
	live?: LiveEditingView;
	openingEditor?: boolean;
	notice?: ReactNode;
	/** Without it, there is no Delete. */
	deletion?: Deletion;
}) {
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const importedFile = useRef<HTMLInputElement>(null);
	const fileHref = useFileHref();
	const editing = Boolean(live || openingEditor);
	const kind = FILE_KINDS[file.kind];
	const shown = file.shownVersion;
	const page = (
		<kind.Full
			title={file.title}
			content={file.content}
			at={{ fileId: file.id, version: shown.number }}
		/>
	);
	const link = () => new URL(fileHref(owner, file.id), window.location.origin).href;
	const exports: ExportOption[] = [
		...(live?.officeFile.exports ?? []),
		{ ...KEPT_AS[file.kind], onSave: () => downloadFile(file) },
	];
	const onImport = live?.officeFile.onImport;
	return (
		<FileStageFrame
			file={file}
			editing={editing}
			present={live?.present}
			openChat={live?.openChat}
			share={<FileShare title={file.title} owner={owner} link={link} exports={exports} />}
			byline={
				editing ? undefined : (
					<>
						{authorName(shown.author, file.chatId === null && shown.number === 1)}{" "}
						<time dateTime={shown.createdAt}>
							{formatTimeAfterVerb(new Date(shown.createdAt), now)}
						</time>
					</>
				)
			}
			note={
				openingEditor ? (
					<span role="status">
						<span className="sr-only">Opening editor</span>
						<FileSkeleton className="inline-block h-2 w-8 max-md:hidden" />
					</span>
				) : (
					live?.status
				)
			}
			primaryAction={
				editing ? (
					openingEditor ? (
						<FileSkeleton className="h-7 w-16" />
					) : (
						live?.presence
					)
				) : (
					<VersionPicker
						file={file}
						versions={versions}
						now={now}
						onVersionChange={onVersionChange}
					/>
				)
			}
			more={
				(editing || deletion) && (
					<MoreMenu variant="bar">
						{editing && (
							<DropdownMenuSub>
								<DropdownMenuSubTrigger>
									<History aria-hidden />
									Version history
								</DropdownMenuSubTrigger>
								<DropdownMenuContent side="left" align="start">
									<VersionItems
										file={file}
										versions={versions}
										now={now}
										onVersionChange={onVersionChange}
									/>
								</DropdownMenuContent>
							</DropdownMenuSub>
						)}
						{live && onImport && (
							<DropdownMenuItem onClick={() => importedFile.current?.click()}>
								<Upload aria-hidden />
								{live.officeFile.importLabel}
							</DropdownMenuItem>
						)}
						{deletion && (
							<DropdownMenuItem variant="destructive" onClick={() => setConfirmingDelete(true)}>
								<Trash2 aria-hidden />
								Delete
							</DropdownMenuItem>
						)}
					</MoreMenu>
				)
			}
			onClose={onClose}
		>
			{notice}
			{live ? (
				live.editor
			) : openingEditor ? (
				<FileContentSkeleton kind={file.kind} />
			) : file.kind === "html" && file.outsideRun ? (
				<LoadOutsideRunPage key={`${file.id}:${shown.number}`} source={file.outsideRun}>
					{page}
				</LoadOutsideRunPage>
			) : (
				page
			)}
			{live && onImport && (
				// Outside the menu, which is gone by the time the member has chosen a file.
				<input
					ref={importedFile}
					type="file"
					accept={live.officeFile.accept}
					hidden
					onChange={(event) => {
						const [chosen] = event.target.files ?? [];
						if (chosen) void onImport(chosen);
						event.target.value = "";
					}}
				/>
			)}
			{deletion && (
				<DeleteDialog
					open={confirmingDelete}
					onOpenChange={setConfirmingDelete}
					title={`Delete ${file.title}?`}
					description={DELETE_DESCRIPTION}
					pending={deletion.pending}
					error={deletion.error}
					onDelete={deletion.onDelete}
				/>
			)}
		</FileStageFrame>
	);
}

function FileStageFrame({
	file,
	editing,
	openChat,
	byline,
	note,
	primaryAction,
	present,
	share,
	more,
	onClose,
	children,
}: {
	file: ListedWrittenFile | undefined;
	editing: boolean;
	openChat?: () => void;
	byline?: ReactNode;
	note?: ReactNode;
	primaryAction: ReactNode;
	present?: Present;
	share: ReactNode;
	more: ReactNode;
	onClose: CloseStage;
	children: ReactNode;
}) {
	const breadcrumb = useContext(FileBreadcrumbContext);
	const [fullScreen, setFullScreen] = useState(false);
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	const Icon = file && FILE_KINDS[file.kind].Icon;
	const showPresent = editing && file?.kind === "slides";
	const showChat = fullScreen && !!openChat;
	const expandLabel = showChat ? "Show chat" : fullScreen ? "Exit full screen" : "Full screen";
	const ExpandIcon = showChat ? MessageSquare : fullScreen ? Minimize2 : Maximize2;
	const title = file?.title ?? (
		<>
			<span className="sr-only">File</span>
			<FileSkeleton className="block h-3 w-28 max-w-full" />
		</>
	);
	return (
		<Stage
			label={file?.title ?? "File"}
			navigation={breadcrumb}
			icon={!breadcrumb && <IconTile size="sm">{Icon && <Icon strokeWidth={2} />}</IconTile>}
			title={breadcrumb ? <FileSwitcher title={file?.title}>{title}</FileSwitcher> : title}
			byline={byline}
			note={note}
			fullScreen={{ on: desktop && fullScreen, onExit: () => setFullScreen(false) }}
			toolbar={
				<>
					{primaryAction}
					{showPresent && <PresentButton onClick={present} />}
					{share}
					<span
						aria-hidden
						className="flex-1 @4xl/stage-header:mx-1 @4xl/stage-header:h-4 @4xl/stage-header:w-px @4xl/stage-header:flex-none @4xl/stage-header:bg-border-strong"
					/>
					<Tooltip label={showChat ? "Exit full screen and show chat" : expandLabel}>
						<button
							type="button"
							aria-label={expandLabel}
							aria-pressed={openChat ? undefined : fullScreen}
							onClick={() => {
								if (showChat) openChat();
								setFullScreen(!fullScreen);
							}}
							className={cn(
								showChat
									? buttonStyles({ variant: "secondary", size: "sm" })
									: iconButtonClassName("bar"),
								"max-md:hidden",
							)}
						>
							<ExpandIcon aria-hidden size={15} strokeWidth={1.75} />
							{showChat && "Show chat"}
						</button>
					</Tooltip>
					{more}
				</>
			}
			onClose={onClose}
		>
			{children}
		</Stage>
	);
}

/** Starts presenting the deck, beside its Share, and drawn as Share is. */
function PresentButton({ onClick }: { onClick?: Present }) {
	return (
		<button
			type="button"
			disabled={!onClick}
			onClick={onClick}
			className="focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-border-strong bg-chip px-2.5 font-medium text-foreground text-xs transition-colors enabled:hover:bg-hover disabled:text-disabled-foreground max-md:glass max-md:h-11 max-md:rounded-full max-md:border-0 max-md:px-3.5 max-md:active:bg-hover-strong"
		>
			<Play aria-hidden size={13} className="fill-current" />
			Present
		</button>
	);
}

/** Which version is shown, and the others to switch to. */
function VersionPicker({
	file,
	versions,
	now,
	onVersionChange,
}: {
	file: WrittenFile;
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
}) {
	const shown = file.shownVersion;
	const isCurrent = shown.number === file.version;
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				aria-label={`Version ${shown.number} of ${file.version}`}
				className={cn(
					"focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-border-strong pr-2 pl-2.5 text-xs transition-colors hover:bg-row-hover",
					// Round on glass on a phone, beside its ⋯.
					"max-md:glass max-md:h-11 max-md:rounded-full max-md:border-0 max-md:pr-3 max-md:pl-3.5 max-md:active:bg-hover-strong max-md:data-popup-open:bg-hover-strong",
					isCurrent ? "text-soft-foreground" : "text-foreground",
				)}
			>
				v{shown.number}
				{isCurrent ? "" : ` of ${file.version}`}
				<ChevronDown aria-hidden size={12} className="text-subtle-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<VersionItems file={file} versions={versions} now={now} onVersionChange={onVersionChange} />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** A file's versions as menu items, the one shown ticked, each switching to it. */
function VersionItems({
	file,
	versions,
	now,
	onVersionChange,
}: {
	file: WrittenFile;
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
}) {
	return versions.map((version) => (
		<DropdownMenuItem
			key={version.number}
			onClick={() => onVersionChange(version.number === file.version ? undefined : version.number)}
		>
			<Check
				aria-hidden
				className={version.number === file.shownVersion.number ? undefined : "invisible"}
			/>
			<span className="flex-1">
				Version {version.number}
				<span className="text-muted-foreground">
					{" "}
					{byline(version.author, file.chatId === null && version.number === 1)}
				</span>
			</span>
			<time dateTime={version.createdAt} className="text-xs text-subtle-foreground">
				{formatListTime(new Date(version.createdAt), now)}
			</time>
		</DropdownMenuItem>
	));
}

interface Group {
	/** "Today", "Earlier this week", then the month: "October", with its year when not this one. */
	label: string;
	files: ListedFile[];
}

const WEEK_MS = 7 * 24 * 60 * 60_000;

/** The files, newest first, under when each was last updated: today, this week, then by month. */
function byWhen(files: readonly ListedFile[], now: Date): Group[] {
	const groups: Group[] = [];
	for (const file of files) {
		const updated = new Date(file.updatedAt);
		const label =
			updated.toDateString() === now.toDateString()
				? "Today"
				: now.getTime() - updated.getTime() < WEEK_MS
					? "Earlier this week"
					: updated.toLocaleDateString(undefined, {
							month: "long",
							year: updated.getFullYear() === now.getFullYear() ? undefined : "numeric",
						});
		const last = groups.at(-1);
		if (last?.label === label) last.files.push(file);
		else groups.push({ label, files: [file] });
	}
	return groups;
}

/** Saves the file as shown, as a file named after its title. */
function downloadFile(file: WrittenFile) {
	const { extension, type, formatContent } = FILE_KINDS[file.kind].file;
	const url = URL.createObjectURL(new Blob([formatContent(file.content)], { type }));
	const link = document.createElement("a");
	link.href = url;
	link.download = fileNameFor(file.title, extension);
	link.click();
	// Safari reads the file after `click` returns, so it is let go of later, not at once.
	setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_READ_MS);
}

/** Long enough for any browser to have read a downloaded file before it is let go of. */
const DOWNLOAD_READ_MS = 60_000;

/** `title` as a file name ending in `.extension`, without the characters file systems refuse. */
function fileNameFor(title: string, extension: string): string {
	const name = title.replace(/[\\/:*?"<>|]+/g, "-").trim();
	return name.toLowerCase().endsWith(`.${extension}`) ? name : `${name}.${extension}`;
}

/** When a file in the list last changed, at the row's end. */
function ListTime({ at, now }: { at: string; now: Date }) {
	return (
		<time dateTime={at} className="shrink-0 text-subtle-foreground text-xs">
			{formatListTime(new Date(at), now)}
		</time>
	);
}

const byline = (author: FileAuthor, memberCreated: boolean) =>
	`by ${author?.name ?? authorName(null, memberCreated).toLowerCase()}`;
