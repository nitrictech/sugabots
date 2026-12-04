import {
	type FileAuthor,
	isEditedLive,
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type ListedMessageFile,
	type ListedWrittenFile,
	type PlacedChat,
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
	Pencil,
	Play,
	Trash2,
	Upload,
} from "lucide-react";
import { type ReactNode, Suspense, useRef, useState } from "react";
import { chatFileUrl } from "@/lib/chat-files.ts";
import { API_DID_NOT_ANSWER, failureMessage } from "@/lib/failure.ts";
import { fileSizeLabel } from "@/lib/file-looks.ts";
import {
	downloadBlob,
	useCreateFile,
	useDeleteFile,
	useFile,
	useFiles,
	useFileVersions,
	useRenameFile,
} from "@/lib/files.ts";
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
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { EmptyState } from "@/ui/empty-state.tsx";
import { FileRow } from "@/ui/file-row.tsx";
import { FLOATING_ON_PHONE, iconButtonClassName } from "@/ui/icon-button.tsx";
import { IconTile } from "@/ui/icon-tile.tsx";
import { Tooltip } from "@/ui/tooltip.tsx";
import { type ExportOption, FileExport, fileActionClass } from "./FileExport.tsx";
import { FileNameInput } from "./FileNameInput.tsx";
import { FILE_KINDS, LoadOutsideRunPage } from "./file-kinds.tsx";
import type { FileChatPoint } from "./file-requests.ts";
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

/** A file without its originating chat may have been created by a member or a bot. */
function authorName(author: FileAuthor, couldBeMember: boolean): string {
	return author?.name ?? (couldBeMember ? "An unknown author" : REMOVED_BOT);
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
	const { data, error, isError } = useFiles(projectId, !selectedId);
	const create = useCreateFile(projectId);
	const navigate = useNavigate();
	const fileHref = useFileHref();
	const { leaveForPage } = useLeave();
	if (selectedId) {
		return (
			<FileStage
				key={selectedId}
				owner={owner}
				navigation={<FileBreadcrumb owner={owner} />}
				fileId={selectedId}
				version={version}
				onVersionChange={(version) => void navigate({ href: fileHref(owner, selectedId, version) })}
				onClose={(how) =>
					how?.replace ? leaveForPage(fileHref(owner)) : void navigate({ href: fileHref(owner) })
				}
			/>
		);
	}
	return (
		<FileListView
			owner={owner}
			files={fileAccessDenied(error) ? "failed" : (data ?? (isError ? "failed" : "loading"))}
			newFile={
				resourcePermissions(owner).editFiles && (
					<NewFile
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
			now={new Date()}
		/>
	);
}

interface FileDirectoryProps {
	owner: ResourceOwner;
	files: readonly ListedFile[] | Loading;
	createError?: string;
	now: Date;
}

export function FileBreadcrumb({ owner }: { owner: ResourceOwner }) {
	const sidebarHidden = useSidebarHiddenBesideChat();
	return (
		<nav
			aria-label="Breadcrumb"
			className={cn(
				"hidden min-w-0 max-w-2/5 items-center gap-1.5 md:flex",
				// Clear of the buttons that bring the sidebar back and open search, as other headers are.
				sidebarHidden && "ml-20",
			)}
		>
			<OwnerPageCrumb owner={owner} page="files" pageLinkClassName="ms-1.5" />
			<CrumbSeparator />
		</nav>
	);
}

export function FileListView({
	newFile,
	...directory
}: FileDirectoryProps & { newFile?: ReactNode }) {
	const { owner } = directory;
	return (
		<Page title="Files" parent={<OwnerCrumb owner={owner} />} place={{ kind: "owner", owner }}>
			{newFile}
			<FileDirectory {...directory} />
		</Page>
	);
}

function FileTitle({
	title,
	onRename,
	importFile,
	onDelete,
}: {
	title: string;
	onRename?: (title: string) => Promise<void>;
	importFile?: { label: string; choose: (() => void) | undefined };
	onDelete?: () => void;
}) {
	const [editing, setEditing] = useState<string>();
	const nameButton = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLInputElement>(null);

	function startRename() {
		setEditing(title);
	}
	let name = <span className="min-w-0 truncate px-1 py-1">{title}</span>;
	if (editing !== undefined && onRename) {
		name = (
			<span className="min-w-0">
				<FileNameInput
					input={input}
					initialTitle={editing}
					onRename={onRename}
					onFinish={(returnFocus) => {
						setEditing(undefined);
						if (returnFocus)
							requestAnimationFrame(() => {
								if (document.activeElement === document.body) nameButton.current?.focus();
							});
					}}
				/>
			</span>
		);
	} else if (onRename) {
		name = (
			<Tooltip label="Rename file" closeOnClick>
				<button
					ref={nameButton}
					type="button"
					aria-label={`${title}, rename file`}
					onClick={startRename}
					className="focus-ring min-w-0 max-w-full cursor-text truncate rounded-sm px-1 py-1 text-left hover:bg-hover max-md:min-h-11"
				>
					{title}
				</button>
			</Tooltip>
		);
	}
	if (!onRename && !importFile && !onDelete) return name;
	return (
		<span className="flex min-w-0 items-center">
			{name}
			<DropdownMenu>
				<Tooltip label="File actions" closeOnClick>
					<DropdownMenuTrigger
						aria-label="File actions"
						className="focus-ring grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground hover:bg-hover hover:text-foreground data-popup-open:bg-chip max-md:size-11"
					>
						<ChevronDown aria-hidden size={14} />
					</DropdownMenuTrigger>
				</Tooltip>
				<DropdownMenuContent
					aria-label="File actions"
					finalFocus={editing !== undefined ? input : undefined}
				>
					{onRename && (
						<DropdownMenuItem onClick={startRename}>
							<Pencil aria-hidden /> Rename file
						</DropdownMenuItem>
					)}
					{importFile && (
						<DropdownMenuItem disabled={!importFile.choose} onClick={importFile.choose}>
							<Upload aria-hidden /> {importFile.label}
						</DropdownMenuItem>
					)}
					{onDelete && (
						<>
							{(onRename || importFile) && <DropdownMenuSeparator />}
							<DropdownMenuItem variant="destructive" onClick={onDelete}>
								<Trash2 aria-hidden /> Delete
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}

function FileDirectory({ owner, files, createError, now }: FileDirectoryProps) {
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
					page="fill"
					icon={<FileText strokeWidth={1.75} />}
				>
					Documents, slide decks and files shared in chats appear here.
				</EmptyState>
			) : (
				<div className="flex flex-col gap-5 px-4 pt-4 pb-12">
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
											<ListedFileRow owner={owner} file={file} now={now} />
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
	now,
}: {
	owner: ResourceOwner;
	file: ListedFile;
	now: Date;
}) {
	return isMessageFile(file) ? (
		<MessageFileRow file={file} now={now} />
	) : (
		<WrittenFileRow owner={owner} file={file} now={now} />
	);
}

/** A file a bot wrote: what kind it is, its title, which version, who made it, and when it last changed. */
function WrittenFileRow({
	owner,
	file,
	now,
}: {
	owner: ResourceOwner;
	file: ListedWrittenFile;
	now: Date;
}) {
	const kind = FILE_KINDS[file.kind];
	return (
		<FileRow
			look="list"
			className="focus-ring transition-colors hover:bg-message-hover"
			render={<OwnerLink owner={owner} to={{ page: "file", fileId: file.id }} />}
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
function MessageFileRow({ file, now }: { file: ListedMessageFile; now: Date }) {
	const author = file.author ?? (file.kind === "attachment" ? "Someone who left" : REMOVED_BOT);
	return (
		<FileRow
			look="list"
			className="focus-ring transition-colors hover:bg-message-hover"
			render={<a href={chatFileUrl(file.chatId, file.id)} target="_blank" rel="noreferrer" />}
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
	navigation,
	besideChat,
	chatPoint,
	fileId,
	version,
	onVersionChange,
	onClose,
}: {
	owner: ResourceOwner;
	navigation?: ReactNode;
	besideChat?: PlacedChat;
	/** A message to point out in the file's chat, such as the edit request View goes to. */
	chatPoint?: FileChatPoint;
	fileId: string;
	version: number | undefined;
	/** `undefined` for the current version. */
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
}) {
	const shown = useFile(fileId, version);
	const versions = useFileVersions(fileId);
	const ownerFiles = useFiles(resourceProjectId(owner));
	const remove = useDeleteFile();
	const rename = useRenameFile(fileId);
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
		navigation,
		versions: versions.data ?? [],
		now: new Date(),
		onVersionChange,
		onClose,
		onRename: resourcePermissions(owner).editFiles ? rename.mutateAsync : undefined,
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
			<Stage label="File" navigation={navigation} icon={null} title="File" onClose={onClose}>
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
				navigation={navigation}
				summary={summary}
				editing={Boolean(
					member &&
						summary &&
						isEditedLive(summary) &&
						(version ?? summary.version) === summary.version,
				)}
				onClose={onClose}
			/>
		);
	}
	const file = shown.data;
	// The current version opens live with the member's access. Earlier versions open from storage.
	if (isEditedLive(file) && file.shownVersion.number === file.version) {
		if (member === undefined && !sessionError)
			return <FileStageView {...view} file={file} openingEditor />;
		if (!member) return <FileStageView {...view} file={file} />;
		return (
			<Suspense fallback={<FileStageView {...view} file={file} openingEditor />}>
				<LiveFileStage
					key={`${member.id}:${file.id}`}
					{...view}
					owner={owner}
					file={file}
					as={member}
					besideChat={besideChat}
					chatPoint={chatPoint}
				/>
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
	navigation,
	summary,
	editing,
	onClose,
}: {
	navigation?: ReactNode;
	summary?: ListedWrittenFile;
	editing: boolean;
	onClose: CloseStage;
}) {
	return (
		<FileStageFrame
			navigation={navigation}
			file={summary}
			editing={editing}
			byline={summary && !editing && <FileSkeleton className="my-1 block h-2 w-20" />}
			presence={editing && <FileSkeleton className="h-7 w-16" />}
			exportMenu={<FileSkeleton className="h-7 w-24 max-md:h-11 max-md:rounded-full" />}
			history={<FileSkeleton className="size-8 max-md:size-11 max-md:rounded-full" />}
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

/** What the stage shows while a file is open in the live editor. */
export interface LiveEditingView {
	openChat?: () => void;
	/** The editor, shown in place of the file's content. */
	editor: ReactNode;
	/** Who else has the file open, first among its controls. */
	presence: ReactNode;
	/** Whether what is being edited is saved, after the title. */
	status: ReactNode;
	/** Reads accepted text on download, or reports an unreadable file and returns no text. Unavailable during recovery. */
	readForExport: (() => string | undefined) | undefined;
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
	/** Additional formats available from the live editor's Export menu. */
	exports: readonly ExportOption[];
	/** Names the format that can replace the editor's content. */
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
	file,
	navigation,
	versions,
	now,
	onVersionChange,
	onClose,
	live,
	openingEditor,
	notice,
	deletion,
	onRename,
}: {
	file: WrittenFile;
	navigation?: ReactNode;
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
	onRename?: (title: string) => Promise<void>;
}) {
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const [importing, setImporting] = useState(false);
	const importedFile = useRef<HTMLInputElement>(null);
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
	const readForExport = editing ? live?.readForExport : () => file.content;
	function downloadFile() {
		const content = readForExport?.();
		if (content === undefined) return;
		const { extension, type, formatContent } = kind.file;
		downloadBlob(new Blob([formatContent(content)], { type }), file.title, extension);
	}
	const exports: ExportOption[] = [
		...(live?.officeFile.exports ?? []),
		{ ...KEPT_AS[file.kind], onSave: readForExport && downloadFile },
	];
	const onImport = live?.officeFile.onImport;
	return (
		<FileStageFrame
			file={file}
			navigation={navigation}
			title={
				<FileTitle
					key={file.id}
					title={file.title}
					onRename={openingEditor ? undefined : onRename}
					importFile={
						live && onImport
							? {
									label: live.officeFile.importLabel,
									choose: importing ? undefined : () => importedFile.current?.click(),
								}
							: undefined
					}
					onDelete={deletion ? () => setConfirmingDelete(true) : undefined}
				/>
			}
			editing={editing}
			present={live?.present}
			openChat={live?.openChat}
			exportMenu={<FileExport exports={exports} />}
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
			presence={openingEditor ? <FileSkeleton className="h-7 w-16" /> : live?.presence}
			history={
				<VersionHistory
					file={file}
					versions={versions}
					now={now}
					onVersionChange={onVersionChange}
				/>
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
						event.target.value = "";
						if (!chosen || importing) return;
						setImporting(true);
						void onImport(chosen).finally(() => setImporting(false));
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
	navigation,
	title,
	editing,
	openChat,
	byline,
	note,
	presence,
	present,
	exportMenu,
	history,
	onClose,
	children,
}: {
	file: ListedWrittenFile | undefined;
	navigation?: ReactNode;
	title?: ReactNode;
	editing: boolean;
	openChat?: () => void;
	byline?: ReactNode;
	note?: ReactNode;
	presence?: ReactNode;
	present?: Present;
	exportMenu: ReactNode;
	history: ReactNode;
	onClose: CloseStage;
	children: ReactNode;
}) {
	const [fullScreen, setFullScreen] = useState(false);
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	const Icon = file && FILE_KINDS[file.kind].Icon;
	const showPresent = editing && file?.kind === "slides";
	const showChat = fullScreen && !!openChat;
	const expandLabel = showChat ? "Show chat" : fullScreen ? "Exit full screen" : "Full screen";
	const ExpandIcon = showChat ? MessageSquare : fullScreen ? Minimize2 : Maximize2;
	return (
		<Stage
			label={file?.title ?? "File"}
			navigation={navigation}
			icon={!navigation && <IconTile size="sm">{Icon && <Icon strokeWidth={2} />}</IconTile>}
			title={
				title ??
				file?.title ?? (
					<>
						<span className="sr-only">File</span>
						<FileSkeleton className="block h-3 w-28 max-w-full" />
					</>
				)
			}
			byline={navigation ? undefined : byline}
			note={note}
			fullScreen={{ on: desktop && fullScreen, onExit: () => setFullScreen(false) }}
			toolbar={
				<>
					{presence}
					{showPresent && <PresentButton onClick={present} />}
					{exportMenu}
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
					{history}
				</>
			}
			onClose={onClose}
		>
			{children}
		</Stage>
	);
}

function PresentButton({ onClick }: { onClick?: Present }) {
	return (
		<button
			type="button"
			disabled={!onClick}
			onClick={onClick}
			className={cn(fileActionClass, "enabled:hover:bg-hover disabled:text-disabled-foreground")}
		>
			<Play aria-hidden size={13} className="fill-current" />
			Present
		</button>
	);
}

/** Which version is shown, and the others to switch to. */
function VersionHistory({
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
			<Tooltip label="Version history" closeOnClick>
				<DropdownMenuTrigger
					aria-label={
						isCurrent
							? "Version history"
							: `Version history, version ${shown.number} of ${file.version}`
					}
					disabled={versions.length === 0}
					className={cn(
						iconButtonClassName("bar"),
						FLOATING_ON_PHONE,
						!isCurrent &&
							"inline-flex w-auto items-center gap-1.5 px-2 text-xs max-md:w-auto max-md:px-3",
					)}
				>
					<History aria-hidden size={18} />
					{!isCurrent && (
						<span>
							v{shown.number} of {file.version}
						</span>
					)}
				</DropdownMenuTrigger>
			</Tooltip>
			<DropdownMenuContent
				align="end"
				aria-label="Version history"
				className="w-64 max-w-(--available-width)"
			>
				{versions.map((version) => (
					<DropdownMenuItem
						key={version.number}
						className="items-start gap-3 px-3 py-2.5"
						aria-current={version.number === shown.number ? "true" : undefined}
						onClick={() =>
							onVersionChange(version.number === file.version ? undefined : version.number)
						}
					>
						<Check
							aria-hidden
							className={cn("mt-0.5", version.number !== shown.number && "invisible")}
						/>
						<span className="flex min-w-0 flex-1 flex-col gap-0.5">
							<span className="flex items-baseline justify-between gap-3">
								<span className="font-medium leading-5">Version {version.number}</span>
								<time
									dateTime={version.createdAt}
									className="shrink-0 whitespace-nowrap text-xs text-subtle-foreground tabular-nums"
								>
									{formatListTime(new Date(version.createdAt), now)}
								</time>
							</span>
							<span className="truncate text-xs text-muted-foreground">
								{byline(version.author, file.chatId === null && version.number === 1)}
							</span>
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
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

/** When a file in the list last changed, at the row's end. */
function ListTime({ at, now }: { at: string; now: Date }) {
	return (
		<time dateTime={at} className="shrink-0 text-subtle-foreground text-xs">
			{formatListTime(new Date(at), now)}
		</time>
	);
}

const byline = (author: FileAuthor, couldBeMember: boolean) =>
	`by ${author?.name ?? authorName(null, couldBeMember).toLowerCase()}`;
