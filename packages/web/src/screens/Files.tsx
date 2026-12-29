import {
	Check,
	CircleAlert,
	Download,
	Ellipsis,
	Expand,
	FileCode,
	FileText,
	FolderOpen,
	History,
	Link as LinkIcon,
	MessageCircle,
	Pencil,
	Play,
	Shrink,
	Trash,
} from "@nitric/suga-icons";
import {
	type FileAuthor,
	importKind,
	isEditedLive,
	type ListedFile,
	type ListedFileVersion,
	type ListedWrittenFile,
	type LiveFileKind,
	MAX_FILE_TITLE_CHARACTERS,
	type OpenedFile,
	type PlacedChat,
	type WrittenFile,
	type WrittenFileKind,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import {
	type ComponentProps,
	type FormEvent,
	type ReactNode,
	type Ref,
	Suspense,
	useCallback,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { client } from "@/api.ts";
import { useLeave } from "@/lib/back-navigation.ts";
import { removeUnsentAttachment, uploadAttachment } from "@/lib/chat-files.ts";
import { API_DID_NOT_ANSWER, failureMessage } from "@/lib/failure.ts";
import { classifyFileLook, fileSizeLabel } from "@/lib/file-looks.ts";
import {
	downloadBlob,
	useCreateFile,
	useDeleteFile,
	useFile,
	useFiles,
	useFileVersions,
	useRenameFile,
} from "@/lib/files.ts";
import {
	DAY_GROUPS,
	type DayGroup,
	dayGroup,
	formatClockTime,
	formatShortDate,
	formatTimeAfterVerb,
} from "@/lib/list-time.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { useNow } from "@/lib/now.ts";
import { holdFileImport } from "@/lib/pending-file-import.ts";
import {
	ownerLink,
	ownerLinkOptions,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { useSaving } from "@/lib/saving.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { useSession } from "@/lib/session.ts";
import { lazyNamed } from "@/routes/lazy-screen.tsx";
import { OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import { DirectoryGroup, DirectoryPage } from "@/shell/Page.tsx";
import { type CloseStage, type RenderStageHeading, Stage } from "@/shell/Stage.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Empty, EmptyHeader, EmptyTitle } from "@/ui/primitives/empty.tsx";
import { Field, FieldLabel } from "@/ui/primitives/field.tsx";
import { HeaderTitle } from "@/ui/primitives/header-title.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/ui/primitives/item.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { useFileEditorPanes } from "./FileEditorPanes.tsx";
import { type ExportOption, FileExport } from "./FileExport.tsx";
import { FileNameInput } from "./FileNameInput.tsx";
import { type FileChat, type FileChatFile, type FileChatPlace, useFileChat } from "./file-chat.ts";
import { FILE_KINDS, LoadOutsideRunPage } from "./file-kinds.tsx";
import type { FileChatPoint } from "./file-requests.ts";
import type { JoinedLiveFile, LiveFileExports } from "./LiveFileEditor.tsx";
import type { Editing, Present } from "./live-editor.tsx";
import { OutOfDateNotice } from "./live-editor-notices.tsx";
import { MessageFiles } from "./MessageFiles.tsx";
import { NewFileMenu, type NewFileProps } from "./NewFile.tsx";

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
const MINUTE_MS = 60_000;

/** A file without its originating chat may have been created by a member or a bot. */
function authorName(author: FileAuthor, couldBeMember: boolean): string {
	return author?.name ?? (couldBeMember ? "An unknown author" : REMOVED_BOT);
}

/**
 * Lists the owner's files, or opens the selected file at the requested version.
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
	const now = useNow(MINUTE_MS, !selectedId);
	const { data, error, isError } = useFiles(projectId, !selectedId);
	const create = useCreateFile(projectId);
	const rename = useRenameFile();
	const remove = useDeleteFile();
	const permissions = resourcePermissions(owner);
	const uploadRequest = useRef<AbortController | null>(null);
	useEffect(() => () => uploadRequest.current?.abort(), []);
	const [importing, setImporting] = useState(false);
	const [importError, setImportError] = useState<string>();
	const navigate = useNavigate();
	const fileHref = useFileHref();
	const { leaveForPage } = useLeave();
	async function importAsNewFile(source: File) {
		const kind = importKind(source.name);
		if (!kind) {
			setImportError("Choose a Word (.docx), PowerPoint (.pptx) or Markdown (.md) file.");
			return;
		}
		setImportError(undefined);
		setImporting(true);
		const request = new AbortController();
		uploadRequest.current = request;
		try {
			const upload = await uploadAttachment({
				projectId,
				file: source,
				signal: request.signal,
				onProgress: () => {},
			});
			const created = await create.mutateAsync({ kind, uploadId: upload.id }).catch(() => {
				removeUnsentAttachment(projectId, upload.id);
			});
			if (!created || request.signal.aborted) return;
			holdFileImport(created.fileId, source);
			await navigate({ href: fileHref(owner, created.fileId) });
		} catch (failure) {
			setImportError(failureMessage(failure));
		} finally {
			uploadRequest.current = null;
			setImporting(false);
		}
	}
	if (selectedId) {
		return (
			<FileStage
				key={selectedId}
				owner={owner}
				navigation={<OwnerPageCrumb owner={owner} page="files" />}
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
				permissions.editFiles
					? {
							creating: importing ? "import" : create.isPending ? create.variables.kind : undefined,
							importFile: (source) => void importAsNewFile(source),
							create: (kind) => {
								setImportError(undefined);
								create.mutate(
									{ kind },
									{ onSuccess: ({ fileId }) => void navigate({ href: fileHref(owner, fileId) }) },
								);
							},
						}
					: undefined
			}
			createError={importError ?? (create.isError ? failureMessage(create.error) : undefined)}
			renameFile={
				permissions.editFiles ? (fileId, title) => rename.mutateAsync({ fileId, title }) : undefined
			}
			deleteFile={permissions.deleteFiles ? (fileId) => remove.mutateAsync(fileId) : undefined}
			now={new Date(now)}
		/>
	);
}

interface FileDirectoryProps {
	owner: ResourceOwner;
	/** Newest change first. */
	files: readonly ListedFile[] | Loading;
	/** Without it, there is no New file. */
	newFile?: NewFileProps;
	createError?: string;
	/** Without it, no row has Rename file. */
	renameFile?: (fileId: string, title: string) => Promise<unknown>;
	/** Without it, no row has Delete. */
	deleteFile?: (fileId: string) => Promise<unknown>;
	now: Date;
}

function FileTitle({
	renderHeading,
	title,
	byline,
	onRename,
	onDelete,
	children,
}: {
	renderHeading: RenderStageHeading;
	title: string;
	byline?: ReactNode;
	onRename?: (title: string) => Promise<void>;
	onDelete?: () => void;
	children?: ReactNode;
}) {
	const [editing, setEditing] = useState<{ title: string; from: "title" | "menu" }>();
	const titleButton = useRef<HTMLButtonElement>(null);
	const actionsButton = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLInputElement>(null);

	let name: ReactNode;
	if (editing !== undefined && onRename) {
		name = renderHeading(
			<FileNameInput
				input={input}
				initialTitle={editing.title}
				onRename={onRename}
				onFinish={(returnFocus) => {
					setEditing(undefined);
					if (!returnFocus) return;
					const trigger = editing.from === "title" ? titleButton : actionsButton;
					requestAnimationFrame(() => {
						if (document.activeElement === document.body) trigger.current?.focus();
					});
				}}
			/>,
		);
	} else if (onRename) {
		name = renderHeading(
			<HeaderTitle
				ref={titleButton}
				variant="inline"
				title={title}
				label={`${title}, rename file`}
				tooltip="Rename"
				onClick={() => setEditing({ title, from: "title" })}
			/>,
		);
	} else {
		name = renderHeading();
	}
	if (!onRename && !onDelete && !children) return name;
	return (
		<Row gap={1.5} className="min-w-0 max-md:flex-1 max-md:justify-between">
			{byline ? (
				<Stack className="min-w-0">
					{name}
					<Text as="p" size="xs" tone="muted" leading="auto" className="truncate">
						{byline}
					</Text>
				</Stack>
			) : (
				name
			)}
			<FileActions
				label="File actions"
				inHeader
				buttonRef={actionsButton}
				finalFocus={editing !== undefined ? input : undefined}
				onRename={onRename && (() => setEditing({ title, from: "menu" }))}
				onDelete={onDelete}
			>
				{children}
			</FileActions>
		</Row>
	);
}

/**
 * A file's ⋯ and its menu, the same in its row and when it's open: Rename file
 * and Delete for those who may, with anything else, such as Copy link, between.
 */
function FileActions({
	label,
	inHeader = false,
	buttonRef,
	finalFocus,
	onRename,
	onDelete,
	children,
}: {
	label: string;
	inHeader?: boolean;
	/** The ⋯ itself, which an open file's title returns focus to once a rename ends. */
	buttonRef?: Ref<HTMLButtonElement>;
	finalFocus?: ComponentProps<typeof DropdownMenuContent>["finalFocus"];
	onRename?: () => void;
	onDelete?: () => void;
	children?: ReactNode;
}) {
	return (
		<DropdownMenu>
			<IconButton
				label="File actions"
				aria-label={label}
				shape="square"
				floatsOnPhone={inHeader}
				className={inHeader ? undefined : "after:absolute after:inset-0"}
				render={<DropdownMenuTrigger ref={buttonRef} />}
			>
				<Ellipsis aria-hidden />
			</IconButton>
			<DropdownMenuContent
				aria-label="File actions"
				align="end"
				className="w-auto"
				finalFocus={finalFocus}
			>
				{onRename && (
					<DropdownMenuItem onClick={onRename}>
						<Pencil aria-hidden /> Rename file
					</DropdownMenuItem>
				)}
				{children}
				{onDelete && (
					<>
						{(onRename || children) && <DropdownMenuSeparator />}
						<DropdownMenuItem variant="destructive" onClick={onDelete}>
							<Trash aria-hidden /> Delete
						</DropdownMenuItem>
					</>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Copies a file's address to the clipboard. */
function CopyLinkItem({ href }: { href: string }) {
	return (
		<DropdownMenuItem
			// The menu closes as it copies, so there is nowhere to say that a copy failed.
			onClick={() => void navigator.clipboard.writeText(href).catch(() => undefined)}
		>
			<LinkIcon aria-hidden /> Copy link
		</DropdownMenuItem>
	);
}

/** A row's Rename file or Delete, kept while its dialog closes so the dialog keeps its words. */
interface RowDialog {
	action: "rename" | "delete";
	file: ListedFile;
	open: boolean;
	/** Counts openings, so each starts afresh rather than with the last one's draft or failure. */
	opening: number;
}

export function FileListView({
	owner,
	files,
	newFile,
	createError,
	renameFile,
	deleteFile,
	now,
}: FileDirectoryProps) {
	const [dialog, setDialog] = useState<RowDialog>();
	const openings = useRef(0);
	const loaded = files === "loading" || files === "failed" ? [] : files;
	const search = useSearchFilter(loaded, (file) => [file.title]);
	// Kept in the list's order, newest change first, rather than best match first.
	const matched = new Set(search.matches);
	function openDialog(action: RowDialog["action"], file: ListedFile) {
		openings.current += 1;
		setDialog({ action, file, open: true, opening: openings.current });
	}
	const closeDialog = () => setDialog((shown) => shown && { ...shown, open: false });
	const empty = Array.isArray(files) && files.length === 0;
	const directory = (
		<DirectoryPage
			title="Files"
			loading={files === "loading"}
			empty={
				empty && {
					title: `No files from ${ownerName(owner)} yet`,
					icon: <FolderOpen />,
					description: "Documents, slide decks and files shared in chats appear here.",
				}
			}
			place={{ kind: "owner", owner }}
			add={newFile && { label: "New file", menu: true, pending: Boolean(newFile.creating) }}
			toolbar={
				loaded.length > 0 && (
					<FilterField label="Filter files" value={search.query} onChange={search.setQuery} />
				)
			}
		>
			{createError && <Alert variant="destructive">{createError}</Alert>}
			{files === "failed" ? (
				<Alert variant="destructive">
					<CircleAlert />
					<AlertTitle>Couldn't load the files</AlertTitle>
					<AlertDescription>{API_DID_NOT_ANSWER}</AlertDescription>
				</Alert>
			) : !empty && search.searching && matched.size === 0 ? (
				<Empty role="status">
					<EmptyHeader>
						<EmptyTitle>{noMatchesLabel("files", search.query)}</EmptyTitle>
					</EmptyHeader>
				</Empty>
			) : (
				byDay(
					loaded.filter((file) => matched.has(file)),
					now,
				).map(({ day, files }, index) => (
					<DirectoryGroup key={day} heading={index === 0 && day === "Earlier" ? undefined : day}>
						{files.map((file) => (
							<ProjectFileRow
								key={file.id}
								owner={owner}
								file={file}
								changedAt={fileTime(file.updatedAt, day, now)}
								onRename={renameFile && (() => openDialog("rename", file))}
								onDelete={deleteFile && (() => openDialog("delete", file))}
							/>
						))}
					</DirectoryGroup>
				))
			)}
			{dialog?.action === "rename" && renameFile && (
				<Dialog
					key={dialog.opening}
					open={dialog.open}
					onOpenChange={(open) => {
						if (!open) closeDialog();
					}}
				>
					<RenameFileForm
						title={dialog.file.title}
						onRename={(title) => renameFile(dialog.file.id, title)}
						onRenamed={closeDialog}
					/>
				</Dialog>
			)}
			{dialog?.action === "delete" && deleteFile && (
				<DeleteFileDialog
					key={dialog.opening}
					title={dialog.file.title}
					open={dialog.open}
					onOpenChange={(open) => {
						if (!open) closeDialog();
					}}
					onDelete={() => deleteFile(dialog.file.id)}
				/>
			)}
		</DirectoryPage>
	);
	return newFile ? <NewFileMenu {...newFile}>{directory}</NewFileMenu> : directory;
}

/** Renaming a file from its row. Save is off until the name changes; while saving fails, the dialog stays open and says why. */
function RenameFileForm({
	title,
	onRename,
	onRenamed,
}: {
	title: string;
	onRename: (title: string) => Promise<unknown>;
	onRenamed: () => void;
}) {
	const [name, setName] = useState(title);
	const next = name.trim();
	const { pending, failure, save } = useSaving();
	const nameId = useId();
	async function submit(event: FormEvent) {
		event.preventDefault();
		if (await save(() => onRename(next))) onRenamed();
	}
	return (
		<DialogForm width="compact" onSubmit={(event) => void submit(event)}>
			<DialogFormHeader title="Rename file" />
			<DialogFormBody>
				<Field>
					<FieldLabel htmlFor={nameId}>Name</FieldLabel>
					<Input
						id={nameId}
						value={name}
						onChange={(event) => setName(event.target.value)}
						maxLength={MAX_FILE_TITLE_CHARACTERS}
						autoComplete="off"
					/>
				</Field>
				{failure !== undefined && (
					<Alert variant="destructive">
						<CircleAlert />
						<AlertTitle>Couldn't rename the file</AlertTitle>
						<AlertDescription>{failureMessage(failure)}</AlertDescription>
					</Alert>
				)}
			</DialogFormBody>
			<DialogFormFooter
				action="Save"
				actionDisabled={pending || next === "" || next === title}
				cancelDisabled={pending}
			/>
		</DialogForm>
	);
}

/** Deleting a file from its row. It stays open until the file is gone, and says why when it can't be. */
function DeleteFileDialog({
	title,
	open,
	onOpenChange,
	onDelete,
}: {
	title: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDelete: () => Promise<unknown>;
}) {
	const { pending, failure, save } = useSaving();
	return (
		<DeleteDialog
			open={open}
			onOpenChange={onOpenChange}
			title={`Delete ${title}?`}
			description={DELETE_DESCRIPTION}
			pending={pending}
			error={failure === undefined ? undefined : failureMessage(failure)}
			onDelete={async () => {
				if (await save(onDelete)) onOpenChange(false);
			}}
		/>
	);
}

/** Group the filtered files by local day, keeping the newest change first within each list. */
function byDay(files: readonly ListedFile[], now: Date) {
	const groups = Object.groupBy(files, (file) => dayGroup(new Date(file.updatedAt), now));
	return DAY_GROUPS.flatMap((day) => {
		const files = groups[day];
		return files ? [{ day, files }] : [];
	});
}

/** Today and Yesterday already give the date, so their rows need only the time. */
function fileTime(at: string, day: DayGroup, now: Date) {
	const changedAt = new Date(at);
	return (
		<time dateTime={at}>
			{day === "Earlier" ? formatShortDate(changedAt, now) : formatClockTime(changedAt)}
		</time>
	);
}

/** The link fills the row. Its sibling menu stays a separate keyboard stop. */
function ProjectFileRow({
	owner,
	file,
	changedAt,
	onRename,
	onDelete,
}: {
	owner: ResourceOwner;
	file: ListedFile;
	changedAt: ReactNode;
	onRename?: () => void;
	onDelete?: () => void;
}) {
	const fileHref = useFileHref();
	const kind = FILE_KINDS[file.kind];
	const author = authorName(file.createdBy, file.kind === "upload" || file.chatId === null);
	const details = [
		file.kind === "upload" ? fileSizeLabel(file.original.size) : `${kind.label} v${file.version}`,
		author,
	];
	return (
		<li className="relative">
			<Item
				size="xs"
				render={ownerLink(owner, { page: "file", fileId: file.id })}
				className="flex-nowrap"
			>
				<Row gap={3} className="me-9 min-w-0 flex-1">
					<ItemMedia variant="icon">
						<Surface variant="muted" padding={2} radius="md" aria-hidden>
							<kind.Icon />
						</Surface>
					</ItemMedia>
					<Stack gap={0.5} className="min-w-0 flex-1">
						<Text weight="medium" className="wrap-anywhere">
							{file.title}
						</Text>
						<Text tone="muted" size="xs" className="flex flex-wrap gap-x-2 wrap-anywhere">
							<SpacedText parts={details} />
							<span className="shrink-0 md:hidden">{changedAt}</span>
						</Text>
					</Stack>
					<Text tone="muted" size="xs" className="shrink-0 max-md:hidden">
						{changedAt}
					</Text>
				</Row>
			</Item>
			<div className="absolute inset-y-0 end-0 flex w-11 items-center justify-center">
				<FileActions
					label={`File actions for ${file.title}`}
					onRename={onRename}
					onDelete={onDelete}
				>
					{file.chatId && (
						<DropdownMenuItem render={ownerLink(owner, { page: "chat", chatId: file.chatId })}>
							<MessageCircle aria-hidden /> Open chat
						</DropdownMenuItem>
					)}
					<CopyLinkItem href={new URL(fileHref(owner, file.id), window.location.origin).href} />
				</FileActions>
			</div>
		</li>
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
	besideChat?: BesideFileChat;
	/** A message to point out in the file's chat, such as the edit request View goes to. */
	chatPoint?: FileChatPoint;
	fileId: string;
	version: number | undefined;
	/** `undefined` for the current version. */
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
}) {
	const projectId = resourceProjectId(owner);
	const shown = useFile(fileId, version);
	const preview = useFile(fileId, besideChat?.card?.version, false);
	const versions = useFileVersions(fileId);
	const ownerFiles = useFiles(projectId);
	const remove = useDeleteFile();
	const rename = useRenameFile();
	const { user, error: sessionError } = useSession();
	const permissions = resourcePermissions(owner);
	const mayEdit = version === undefined && permissions.editFiles;
	// A file another project keeps is not shown here, where its link and Delete would be this owner's.
	const ownersFile = ownerFiles.data?.find((file) => file.id === fileId);
	const notOwners = ownerFiles.isSuccess && !ownersFile && !ownerFiles.isFetching;
	const hidden = notOwners || fileAccessDenied(ownerFiles.error) || fileAccessDenied(shown.error);
	const loadFailed = (ownerFiles.isError && !ownersFile) || (shown.isError && !shown.data);
	const failure = hidden ? "File not found" : loadFailed ? "Couldn't load file" : undefined;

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
		onRename: mayEdit ? (title: string) => rename.mutateAsync({ fileId, title }) : undefined,
		deletion:
			version === undefined && permissions.deleteFiles
				? {
						pending: remove.isPending,
						error: remove.error ? failureMessage(remove.error) : undefined,
						onDelete: deleteFile,
					}
				: undefined,
	};
	if (failure) {
		return (
			<Stage
				label="File"
				pageTitle={failure}
				navigation={navigation}
				icon={null}
				title="File"
				onClose={onClose}
			>
				<EmptyState title={failure}>
					{hidden ? "It may have been removed or you may have lost access." : API_DID_NOT_ANSWER}
				</EmptyState>
			</Stage>
		);
	}
	const file = ownersFile && shown.data;
	const listed = ownersFile?.kind === "upload" ? undefined : ownersFile;
	const loading = (openingEditor?: OpeningFileEditor) => (
		<FileStageView {...view} file={undefined} summary={ownersFile} openingEditor={openingEditor} />
	);
	const openingFile = file ?? listed ?? fileFromChat(besideChat, projectId, shown.data, preview);

	const memberId =
		user?.id ?? (user === undefined && !sessionError ? besideChat?.memberId : undefined);
	if (openingFile && isEditedLive(openingFile) && version === undefined) {
		if (!file && !besideChat)
			return loading(user ? openingFileEditor(openingFile.kind) : undefined);
		const currentFile = file && isEditedLive(file) ? file : undefined;
		if (memberId) {
			return (
				<FileEditorStage
					key={`${memberId}:${fileId}`}
					place={{
						file: openingFile,
						owner,
						memberId,
						besideChat: besideChat?.chat,
						chatPoint,
					}}
					listed={listed}
					file={currentFile}
					as={user ?? undefined}
					view={view}
				/>
			);
		}
		if (currentFile && user === undefined && !sessionError)
			return (
				<FileStageView
					{...view}
					file={currentFile}
					openingEditor={openingFileEditor(currentFile.kind)}
				/>
			);
	}
	if (!file) return loading();
	return (
		<FileStageView
			{...view}
			file={file}
			pinned={version !== undefined}
			uploadAction={
				mayEdit &&
				file.kind === "upload" &&
				importKind(file.original.name) && (
					<Suspense fallback={null}>
						<ImportUpload file={file} />
					</Suspense>
				)
			}
		/>
	);
}

interface BesideFileChat {
	chat: PlacedChat;
	memberId: string;
	card?: { version: number; created?: FileChatFile };
}

/** A file card and its numbered preview can place the chat before the project's file list arrives. */
function fileFromChat(
	beside: BesideFileChat | undefined,
	projectId: string,
	shown: OpenedFile | undefined,
	preview: Pick<ReturnType<typeof useFile>, "data" | "error">,
) {
	if (!beside || beside.chat.projectId !== projectId) return undefined;
	if (!beside.card) return shown?.chatId === beside.chat.id ? shown : undefined;
	return (
		shown ?? (fileAccessDenied(preview.error) ? undefined : (preview.data ?? beside.card.created))
	);
}

type EditedFile = WrittenFile & { kind: LiveFileKind };

/**
 * A file members edit live opened large at its current version, joining
 * its live document once its content and the member are known. The stage is
 * laid out for the editor from the first frame.
 */
export function FileEditorStage({
	place,
	listed,
	file,
	as,
	view,
}: {
	place: FileChatPlace;
	listed: ListedWrittenFile | undefined;
	file: EditedFile | undefined;
	as: Editing | undefined;
	view: FileStageControls;
}) {
	const chat = useFileChat(place);
	const [joined, setJoined] = useState<JoinedLiveFile>();
	const joining = file !== undefined && as !== undefined;
	return (
		<>
			{joining && (
				<Suspense fallback={null}>
					<LiveFileJoin
						file={file}
						memberId={as.id}
						projectId={resourceProjectId(place.owner)}
						onJoinedChange={setJoined}
					/>
				</Suspense>
			)}
			<FileEditorStageView
				{...view}
				chat={chat}
				summary={listed}
				file={file}
				as={as}
				joined={joined}
			/>
		</>
	);
}

/**
 * The stage of a file members edit live, holding the editor on `joined` in
 * place of the file's content once it is open, with who else is in it and
 * whether what is typed is saved. Until then, the editor's place is held.
 * While the live document can't be joined, as when the API
 * refuses the member or can't be reached, the file is read instead, at its
 * current version, as an earlier one is.
 */
export function FileEditorStageView({
	chat,
	summary,
	file,
	as,
	joined,
	...controls
}: FileStageControls & {
	chat: FileChat;
	/** The file as its project lists it, which names it while its content loads. */
	summary: ListedWrittenFile | undefined;
	/** The file at its current version, once loaded. */
	file: EditedFile | undefined;
	as: Editing | undefined;
	/** The file's live document as this tab has joined it; nothing until it has begun to. */
	joined: JoinedLiveFile | undefined;
}) {
	const opened = joined?.document;
	const live = opened?.state === "open" || opened?.state === "recovering" ? opened : undefined;
	const closed = opened !== undefined && !live && opened.state !== "opening";
	const panes = useFileEditorPanes(
		chat,
		closed ? "closed" : live ? (live.readOnly ? "view" : "edit") : "opening",
	);
	const [presenceSlot, setPresenceSlot] = useState<HTMLElement | null>(null);
	const [statusSlot, setStatusSlot] = useState<HTMLElement | null>(null);
	// A function kept in state is set with one that returns it, or React would call it.
	const [present, setPresent] = useState<Present>();
	const onPresent = useCallback(
		(presenter: Present | undefined) => setPresent(() => presenter),
		[],
	);
	const [exports, setExports] = useState<LiveFileExports>();
	if (file && closed) {
		const noun = file.kind === "slides" ? "deck" : "document";
		return (
			<FileStageView
				{...controls}
				file={file}
				notice={opened?.state === "refused" && <OutOfDateNotice noun={noun} />}
			/>
		);
	}
	if (!file || !as || !joined || !live) {
		const openingEditor = openingFileEditor(chat.file.kind, panes);
		return (
			<FileStageView
				{...controls}
				file={file}
				summary={summary}
				openingEditor={file || summary ? openingEditor : undefined}
			/>
		);
	}
	const { Editor } = joined;
	return (
		<FileStageView
			{...controls}
			file={file}
			live={{
				editor: panes.withEditor(
					<Editor
						joined={live}
						file={file}
						as={as}
						bot={panes.editorBot}
						presenceSlot={presenceSlot}
						statusSlot={statusSlot}
						suggestionsInChat={live.state === "open" ? panes.suggestionsInChat : undefined}
						onPresent={onPresent}
						onExportsChange={setExports}
					/>,
					live.state === "recovering",
				),
				presence: (
					<>
						<span ref={setPresenceSlot} className="flex items-center gap-2" />
						{panes.toggleChat}
					</>
				),
				status: <span ref={setStatusSlot} />,
				readForExport: exports?.readForExport,
				officeExports: exports?.officeExports ?? [],
				present,
			}}
		/>
	);
}

function fileAccessDenied(error: unknown) {
	return (
		isApiFailure(error) &&
		(error._tag === "Unauthorized" || error._tag === "Forbidden" || error._tag === "NotFound")
	);
}

/*
 * The editors' libraries are a large part of the app that only a file edited
 * live needs, so they load with the first one opened. The join hands the
 * stage its editor, from the same load, so nothing waits on the editor alone.
 */
const ImportUpload = lazyNamed(
	() => import("./live-editor.tsx").then(({ ImportUpload }) => ({ ImportUpload })),
	"ImportUpload",
);

const LiveFileJoin = lazyNamed(
	() => import("./LiveFileEditor.tsx").then(({ LiveFileJoin }) => ({ LiveFileJoin })),
	"LiveFileJoin",
);

interface OpeningFileEditor {
	content: ReactNode;
	/** Its content leaves the stage's padding around its own parts. */
	bare: boolean;
	presence: ReactNode;
}

function openingFileEditor(
	kind: WrittenFileKind,
	panes?: ReturnType<typeof useFileEditorPanes>,
): OpeningFileEditor {
	const content = <FileContentSkeleton kind={kind} />;
	return {
		content: panes ? panes.withEditor(content) : content,
		bare: Boolean(panes),
		presence: (
			<>
				<Skeleton aria-hidden className="h-7 w-16" />
				{panes?.toggleChat}
			</>
		),
	};
}

function FileContentSkeleton({ kind }: { kind?: ListedFile["kind"] }) {
	return (
		<Surface aria-hidden variant="card" padding={6} className="min-h-0 flex-1">
			<Stack gap={3}>
				{kind === "slides" ? (
					<Skeleton className="mx-auto aspect-video w-full max-w-slide" />
				) : (
					<>
						<Skeleton className="mb-2 h-4 w-1/3" />
						<Skeleton className="h-2 w-3/4" />
						<Skeleton className="h-2 w-1/2" />
					</>
				)}
			</Stack>
		</Surface>
	);
}

const DELETE_DESCRIPTION = "This deletes every version for everyone. This can't be undone.";

/** Deleting what is shown, for those who may. */
export interface Deletion {
	pending: boolean;
	error?: string;
	onDelete: () => void;
}

/** What the stage shows while a file is open in the live editor. */
export interface LiveEditingView {
	/** The editor, shown in place of the file's content. */
	editor: ReactNode;
	/** Who else has the file open, first among its controls. */
	presence: ReactNode;
	/** Whether what is being edited is saved, after the title. */
	status: ReactNode;
	/** Reads accepted text on download, or reports an unreadable file and returns no text. Unavailable during recovery. */
	readForExport: (() => string | undefined) | undefined;
	officeExports: readonly ExportOption[];
	/** Presents the deck once its editor is ready. */
	present?: Present;
}

/** The file each kind is kept as, as an export says it. */
const KEPT_AS: Record<WrittenFileKind, Omit<ExportOption, "onSave">> = {
	markdown: { label: "Markdown", description: "Plain-text .md file", Icon: FileCode },
	slides: { label: "HTML", description: "The deck's slides as an .html file", Icon: FileCode },
	html: { label: "Web page", description: ".html file that opens in a browser", Icon: FileText },
};

interface FileStageControls {
	navigation?: ReactNode;
	/** Newest first. */
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
	onClose: CloseStage;
	/** Without it, there is no Delete. */
	deletion?: Deletion;
	onRename?: (title: string) => Promise<void>;
}

/**
 * A file opened large, with its controls: read at the version shown, or
 * edited live. While its content loads, placeholders stand in for it, in
 * the places it will take.
 */
export function FileStageView({
	file,
	summary,
	navigation,
	versions,
	now,
	onVersionChange,
	onClose,
	live,
	pinned,
	uploadAction,
	openingEditor,
	notice,
	deletion,
	onRename,
}: FileStageControls & {
	/** Nothing while its content loads. */
	file: OpenedFile | undefined;
	/** A numbered link always shows saved content, even if it is the latest version. */
	pinned?: boolean;
	/** Offered on the latest upload to members who may edit it. */
	uploadAction?: ReactNode;
	/** The file as its project lists it, which names it while its content loads. */
	summary?: ListedFile;
	/** Without it, the file is read, at the version shown. */
	live?: LiveEditingView;
	openingEditor?: OpeningFileEditor;
	notice?: ReactNode;
}) {
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	const editing = Boolean(live || openingEditor);
	const bare = Boolean(live) || openingEditor?.bare;
	if (!file)
		return (
			<FileStageFrame
				navigation={navigation}
				file={summary}
				desktop={desktop}
				editing={editing}
				presence={openingEditor?.presence}
				bare={bare}
				exportMenu={<Skeleton aria-hidden className="h-7 w-24" />}
				history={<Skeleton aria-hidden className="size-7" />}
				onClose={onClose}
			>
				<span role="status" className="sr-only">
					Loading file
				</span>
				{/* Second, as a loaded file's content is, so a chat beside it stays mounted as that arrives. */}
				{openingEditor?.content ?? <FileContentSkeleton kind={summary?.kind} />}
			</FileStageFrame>
		);
	const shown = file.shownVersion;
	const byline = !editing && !navigation && (
		<>
			{authorName(shown.author, file.chatId === null && shown.number === 1)}{" "}
			<time dateTime={shown.createdAt}>{formatTimeAfterVerb(new Date(shown.createdAt), now)}</time>
		</>
	);
	let page: ReactNode;
	let exportMenu: ReactNode;
	if (file.kind === "upload") {
		const original = file.original;
		const url = client.urls.liveFiles.original({ params: { fileId: file.id } });
		const image = classifyFileLook({ name: original.name, type: original.contentType }) === "image";
		page = (
			<EmptyState
				title={<Text className="wrap-anywhere">{original.name}</Text>}
				icon={!image && <FILE_KINDS.upload.Icon />}
				actions={
					<>
						{uploadAction}
						<Link
							to={url}
							download={original.name}
							reloadDocument
							className={buttonVariants({ variant: "outline" })}
						>
							<Download aria-hidden /> Download original
						</Link>
					</>
				}
			>
				{image && (
					<MessageFiles files={[{ type: "file", id: file.id, ...original }]} fileUrl={() => url} />
				)}
				{fileSizeLabel(original.size)}
			</EmptyState>
		);
	} else {
		const kind = FILE_KINDS[file.kind];
		page = (
			<kind.Full
				title={file.title}
				content={file.content}
				at={{ fileId: file.id, version: shown.number }}
			/>
		);
		const readForExport = editing ? live?.readForExport : () => file.content;
		const downloadFile = () => {
			const content = readForExport?.();
			if (content === undefined) return;
			const { extension, type, formatContent } = kind.file;
			downloadBlob(new Blob([formatContent(content)], { type }), file.title, extension);
		};
		exportMenu = (
			<FileExport
				submenu={!desktop}
				exports={[
					...(live?.officeExports ?? []),
					{ ...KEPT_AS[file.kind], onSave: readForExport && downloadFile },
				]}
			/>
		);
	}
	const history = (
		<VersionHistory
			submenu={!desktop}
			file={file}
			versions={versions}
			now={now}
			onVersionChange={onVersionChange}
		/>
	);
	return (
		<FileStageFrame
			file={file}
			desktop={desktop}
			navigation={navigation}
			renderTitle={(renderHeading) => (
				<FileTitle
					key={file.id}
					renderHeading={renderHeading}
					title={file.title}
					byline={!desktop && byline}
					onRename={openingEditor ? undefined : onRename}
					onDelete={deletion ? () => setConfirmingDelete(true) : undefined}
				>
					{!desktop && (
						<>
							{exportMenu}
							{history}
						</>
					)}
				</FileTitle>
			)}
			editing={editing}
			present={live?.present}
			exportMenu={exportMenu}
			byline={desktop && byline}
			note={
				openingEditor ? (
					<span role="status" className="sr-only">
						Opening editor
					</span>
				) : (
					live?.status
				)
			}
			presence={openingEditor?.presence ?? live?.presence}
			bare={bare}
			history={history}
			onClose={onClose}
		>
			{notice}
			{(pinned || shown.number !== file.version) && (
				<Row justify="end" gap={3} className="mb-3">
					{!desktop && shown.number !== file.version && (
						<Text size="sm" weight="medium">
							v{shown.number} of {file.version}
						</Text>
					)}
					<Button variant="outline" size="sm" onClick={() => onVersionChange(undefined)}>
						Open latest version
					</Button>
				</Row>
			)}
			{live ? (
				live.editor
			) : openingEditor ? (
				openingEditor.content
			) : file.kind === "html" && file.outsideRun ? (
				<LoadOutsideRunPage key={`${file.id}:${shown.number}`} source={file.outsideRun}>
					{page}
				</LoadOutsideRunPage>
			) : (
				page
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
	desktop,
	navigation,
	renderTitle,
	editing,
	byline,
	note,
	presence,
	bare,
	present,
	exportMenu,
	history,
	onClose,
	children,
}: {
	file: ListedFile | OpenedFile | undefined;
	desktop: boolean;
	navigation?: ReactNode;
	renderTitle?: ComponentProps<typeof Stage>["renderTitle"];
	editing: boolean;
	byline?: ReactNode;
	note?: ReactNode;
	presence?: ReactNode;
	/** The live editor is shown, which pads itself so its chat reaches the stage's edges. */
	bare?: boolean;
	present?: Present;
	exportMenu: ReactNode;
	history: ReactNode;
	onClose: CloseStage;
	children: ReactNode;
}) {
	const [fullScreen, setFullScreen] = useState(false);
	const Icon = file && FILE_KINDS[file.kind].Icon;
	const showPresent = editing && file?.kind === "slides";
	const editorControls = (
		<>
			{presence}
			{showPresent && <PresentButton onClick={present} />}
		</>
	);
	const FullScreenIcon = fullScreen ? Shrink : Expand;
	const versionTitle =
		file && "shownVersion" in file && file.shownVersion.number !== file.version
			? `${file.title} (v${file.shownVersion.number})`
			: undefined;
	return (
		<Stage
			label={file?.title ?? "File"}
			pageTitle={versionTitle}
			navigation={navigation}
			icon={!navigation && Icon && <Icon aria-hidden />}
			title={file?.title ?? <span className="sr-only">File</span>}
			renderTitle={renderTitle}
			byline={byline}
			note={desktop && note}
			fullScreen={{ on: desktop && fullScreen, onExit: () => setFullScreen(false) }}
			bare={bare}
			toolbar={
				desktop && (
					<>
						{editorControls}
						{exportMenu}
						{/* Sets the controls for how the file is shown apart, at the row's end when the toolbar has its own. */}
						<span aria-hidden className="min-w-2 flex-1" />
						<IconButton
							label={fullScreen ? "Exit full screen" : "Full screen"}
							shape="square"
							onClick={() => setFullScreen(!fullScreen)}
						>
							<FullScreenIcon aria-hidden />
						</IconButton>
						{history}
					</>
				)
			}
			onClose={onClose}
		>
			{!desktop && editing && (
				<Row justify="between" gap={2} wrap className={cn("shrink-0", bare ? "mx-4" : "mb-3")}>
					{note && <span className="sr-only">{note}</span>}
					{editorControls}
				</Row>
			)}
			{children}
		</Stage>
	);
}

function PresentButton({ onClick }: { onClick?: Present }) {
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	if (!desktop)
		return (
			<IconButton label="Present" floatsOnPhone disabled={!onClick} onClick={onClick}>
				<Play aria-hidden />
			</IconButton>
		);
	return (
		<Button variant="outline" size="sm" disabled={!onClick} onClick={onClick}>
			<Play aria-hidden data-icon="inline-start" />
			Present
		</Button>
	);
}

/** Which version is shown, and the others to switch to. */
function VersionHistory({
	submenu,
	file,
	versions,
	now,
	onVersionChange,
}: {
	submenu: boolean;
	file: OpenedFile;
	versions: readonly ListedFileVersion[];
	now: Date;
	onVersionChange: (version: number | undefined) => void;
}) {
	const shown = file.shownVersion;
	const isCurrent = shown.number === file.version;
	const items = versions.map((version) => (
		<DropdownMenuItem
			key={version.number}
			aria-current={version.number === shown.number ? "true" : undefined}
			onClick={() => onVersionChange(version.number === file.version ? undefined : version.number)}
		>
			<Item size="xs" className="w-full">
				<ItemMedia>
					<Check aria-hidden className={cn(version.number !== shown.number && "invisible")} />
				</ItemMedia>
				<ItemContent className="gap-0">
					<ItemTitle>
						Version {version.number}
						{version.original && " (original upload)"}
					</ItemTitle>
					<ItemDescription>
						{authorName(version.author, file.chatId === null && version.number === 1)}{" "}
						<time dateTime={version.createdAt}>
							{formatTimeAfterVerb(new Date(version.createdAt), now)}
						</time>
					</ItemDescription>
				</ItemContent>
			</Item>
		</DropdownMenuItem>
	));
	if (submenu) {
		if (versions.length === 0)
			return (
				<DropdownMenuItem disabled>
					<History aria-hidden /> Version history
				</DropdownMenuItem>
			);
		return (
			<DropdownMenuSub>
				<DropdownMenuSubTrigger>
					<History aria-hidden /> Version history
				</DropdownMenuSubTrigger>
				<DropdownMenuSubContent
					side="bottom"
					align="end"
					sideOffset={4}
					aria-label="Version history"
				>
					{items}
				</DropdownMenuSubContent>
			</DropdownMenuSub>
		);
	}
	return (
		<DropdownMenu>
			{isCurrent ? (
				<IconButton
					label="Version history"
					shape="square"
					disabled={versions.length === 0}
					render={<DropdownMenuTrigger />}
				>
					<History aria-hidden />
				</IconButton>
			) : (
				<Tooltip>
					<TooltipTrigger
						closeOnClick
						render={
							<DropdownMenuTrigger
								aria-label={`Version history, version ${shown.number} of ${file.version}`}
								disabled={versions.length === 0}
								render={<Button variant="ghost" size="sm" />}
							>
								<History aria-hidden data-icon="inline-start" />v{shown.number} of {file.version}
							</DropdownMenuTrigger>
						}
					/>
					<TooltipContent side="bottom">Version history</TooltipContent>
				</Tooltip>
			)}
			<DropdownMenuContent align="end" aria-label="Version history" className="w-auto">
				{items}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
