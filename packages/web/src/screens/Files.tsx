import {
	type FileAuthor,
	isEditedLive,
	isMessageFile,
	type ListedFile,
	type ListedFileVersion,
	type ListedMessageFile,
	type ListedWrittenFile,
	type LiveFileKind,
	MAX_FILE_TITLE_CHARACTERS,
	type PlacedChat,
	type WrittenFile,
	type WrittenFileKind,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { cn } from "cn";
import {
	Check,
	CircleAlert,
	Ellipsis,
	FileCode,
	FileText,
	FolderOpen,
	History,
	LinkIcon,
	Maximize2,
	MessageSquare,
	Minimize2,
	Paperclip,
	Pencil,
	Play,
	Trash2,
} from "lucide-react";
import {
	type ComponentProps,
	type FormEvent,
	type ReactElement,
	type ReactNode,
	type Ref,
	Suspense,
	useCallback,
	useId,
	useRef,
	useState,
} from "react";
import { useLeave } from "@/lib/back-navigation.ts";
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
import {
	DAY_GROUPS,
	type DayGroup,
	dayGroup,
	formatClockTime,
	formatShortDate,
	formatTimeAfterVerb,
} from "@/lib/list-time.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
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
import { CrumbSeparator, OwnerCrumb, OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import { DirectoryBody, Page } from "@/shell/Page.tsx";
import { type CloseStage, Stage } from "@/shell/Stage.tsx";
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
import { Button } from "@/ui/primitives/button.tsx";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/ui/primitives/card.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/ui/primitives/empty.tsx";
import { Field, FieldLabel } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/ui/primitives/item.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Table, TableBody, TableCell, TableRow } from "@/ui/primitives/table.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { useFileEditorPanes } from "./FileEditorPanes.tsx";
import { type ExportOption, FileExport } from "./FileExport.tsx";
import { FileNameInput } from "./FileNameInput.tsx";
import { type FileChat, type FileChatFile, type FileChatPlace, useFileChat } from "./file-chat.ts";
import { FILE_KINDS, LoadOutsideRunPage } from "./file-kinds.tsx";
import type { FileChatPoint } from "./file-requests.ts";
import type { JoinedLiveFile, LiveFileExports } from "./LiveFileEditor.tsx";
import type { Editing, Present } from "./live-editor.tsx";
import { OutOfDateNotice } from "./live-editor-notices.tsx";
import { NewFile, type NewFileProps } from "./NewFile.tsx";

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
	const rename = useRenameFile();
	const remove = useDeleteFile();
	const permissions = resourcePermissions(owner);
	const [importing, setImporting] = useState(false);
	const [importError, setImportError] = useState<string>();
	const navigate = useNavigate();
	const fileHref = useFileHref();
	const { leaveForPage } = useLeave();
	async function importAsNewFile(source: File) {
		const extension = source.name.match(/\.(?:docx|pptx)$/i);
		if (!extension) {
			setImportError("Choose a Word (.docx) or PowerPoint (.pptx) file.");
			return;
		}
		const kind = extension[0].toLowerCase() === ".docx" ? "markdown" : "slides";
		const title = source.name
			.slice(0, -extension[0].length)
			.replace(/\p{Cc}/gu, " ")
			.trim()
			.slice(0, MAX_FILE_TITLE_CHARACTERS)
			.trimEnd();
		setImportError(undefined);
		setImporting(true);
		try {
			const created = await create.mutateAsync({ kind }).catch(() => undefined);
			if (!created) return;
			const { fileId } = created;
			if (title) await rename.mutateAsync({ fileId, title }).catch(() => undefined);
			holdFileImport(fileId, source);
			await navigate({ href: fileHref(owner, fileId) }).catch(() => undefined);
		} finally {
			setImporting(false);
		}
	}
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
			now={new Date()}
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

export function FileBreadcrumb({ owner }: { owner: ResourceOwner }) {
	return (
		<nav aria-label="Breadcrumb" className="hidden min-w-0 max-w-2/5 items-center gap-1.5 md:flex">
			<OwnerPageCrumb owner={owner} page="files" pageLinkClassName="ms-1.5" />
			<CrumbSeparator />
		</nav>
	);
}

export function FileListView(directory: FileDirectoryProps) {
	const { owner } = directory;
	return (
		<Page title="Files" parent={<OwnerCrumb owner={owner} />} place={{ kind: "owner", owner }}>
			<FileDirectory {...directory} />
		</Page>
	);
}

function FileTitle({
	title,
	onRename,
	onDelete,
}: {
	title: string;
	onRename?: (title: string) => Promise<void>;
	onDelete?: () => void;
}) {
	const [editing, setEditing] = useState<{ title: string; from: "title" | "menu" }>();
	const titleButton = useRef<HTMLButtonElement>(null);
	const actionsButton = useRef<HTMLButtonElement>(null);
	const input = useRef<HTMLInputElement>(null);

	let name = <span className="min-w-0 truncate">{title}</span>;
	if (editing !== undefined && onRename) {
		name = (
			<span className="min-w-0">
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
				/>
			</span>
		);
	} else if (onRename) {
		name = (
			<Tooltip>
				<TooltipTrigger
					closeOnClick
					render={
						<Button
							ref={titleButton}
							variant="ghost"
							className="min-w-0 shrink"
							aria-label={`${title}, rename file`}
							onClick={() => setEditing({ title, from: "title" })}
						>
							<span className="truncate">{title}</span>
						</Button>
					}
				/>
				<TooltipContent side="bottom">Rename file</TooltipContent>
			</Tooltip>
		);
	}
	if (!onRename && !onDelete) return name;
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			{name}
			<FileActions
				label="File actions"
				inHeader
				buttonRef={actionsButton}
				finalFocus={editing !== undefined ? input : undefined}
				onRename={onRename && (() => setEditing({ title, from: "menu" }))}
				onDelete={onDelete}
			/>
		</span>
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
							<Trash2 aria-hidden /> Delete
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
	file: ListedWrittenFile;
	open: boolean;
	/** Counts openings, so each starts afresh rather than with the last one's draft or failure. */
	opening: number;
}

function FileDirectory({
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
	const search = useSearchFilter(loaded, (file) => [isMessageFile(file) ? file.name : file.title]);
	// Kept in the list's order, newest change first, rather than best match first.
	const matched = new Set(search.matches);
	function openDialog(action: RowDialog["action"], file: ListedWrittenFile) {
		openings.current += 1;
		setDialog({ action, file, open: true, opening: openings.current });
	}
	const closeDialog = () => setDialog((shown) => shown && { ...shown, open: false });
	const createFailure = createError && <Alert variant="destructive">{createError}</Alert>;
	if (files !== "loading" && files !== "failed" && files.length === 0) {
		return (
			<>
				{createFailure && <div className="px-4 pt-4">{createFailure}</div>}
				<EmptyState
					title={`No files from ${ownerName(owner)} yet`}
					page="fill"
					icon={<FolderOpen strokeWidth={1.75} />}
					actions={newFile && <NewFile {...newFile} variant="default" />}
				>
					Documents, slide decks and files shared in chats appear here.
				</EmptyState>
			</>
		);
	}
	return (
		<DirectoryBody>
			{createFailure}
			<Card>
				<CardHeader>
					<CardTitle>
						Files{" "}
						{loaded.length > 0 && (
							<Text tone="muted" size="xs" weight="normal">
								{loaded.length}
							</Text>
						)}
					</CardTitle>
					{newFile && (
						<CardAction>
							<NewFile {...newFile} variant="outline" />
						</CardAction>
					)}
				</CardHeader>
				<CardContent>
					{files === "failed" ? (
						<Alert variant="destructive">
							<CircleAlert />
							<AlertTitle>Couldn't load the files</AlertTitle>
							<AlertDescription>{API_DID_NOT_ANSWER}</AlertDescription>
						</Alert>
					) : files === "loading" ? (
						<Empty className="w-full">
							<EmptyHeader>
								<EmptyMedia variant="icon">
									<Spinner />
								</EmptyMedia>
								<EmptyTitle>Loading files…</EmptyTitle>
							</EmptyHeader>
						</Empty>
					) : (
						<Stack gap={6}>
							<FilterField label="Filter files" value={search.query} onChange={search.setQuery} />
							{search.searching && matched.size === 0 ? (
								<Empty role="status" className="w-full">
									<EmptyHeader>
										<EmptyTitle>{noMatchesLabel("files", search.query)}</EmptyTitle>
									</EmptyHeader>
								</Empty>
							) : (
								byDay(
									files.filter((file) => matched.has(file)),
									now,
								).map((group) => (
									<FileDayGroup key={group.day} day={group.day}>
										{group.files.map((file) =>
											isMessageFile(file) ? (
												<MessageFileRow key={file.id} owner={owner} file={file} now={now} />
											) : (
												<WrittenFileRow
													key={file.id}
													owner={owner}
													file={file}
													now={now}
													onRename={renameFile && (() => openDialog("rename", file))}
													onDelete={deleteFile && (() => openDialog("delete", file))}
												/>
											),
										)}
									</FileDayGroup>
								))
							)}
						</Stack>
					)}
				</CardContent>
			</Card>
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
		</DirectoryBody>
	);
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

/** A file a bot wrote: what kind it is, its title, which version, who made it, and when it last changed. */
function WrittenFileRow({
	owner,
	file,
	now,
	onRename,
	onDelete,
}: {
	owner: ResourceOwner;
	file: ListedWrittenFile;
	now: Date;
	onRename?: () => void;
	onDelete?: () => void;
}) {
	const fileHref = useFileHref();
	const kind = FILE_KINDS[file.kind];
	const changedAt = fileTime(file.updatedAt, now);
	const details = [
		kind.label,
		`v${file.version}`,
		authorName(file.createdBy, file.chatId === null),
	];
	return (
		<TableRow className="relative">
			<TableCell className="w-full max-w-0">
				<FileLink
					render={ownerLink(owner, { page: "file", fileId: file.id })}
					icon={<kind.Icon />}
					name={file.title}
					details={details}
					changedAt={changedAt}
				/>
			</TableCell>
			<TableCell className="absolute inset-y-0 end-0 flex items-center">
				<FileActions
					label={`File actions for ${file.title}`}
					onRename={onRename}
					onDelete={onDelete}
				>
					<CopyLinkItem href={new URL(fileHref(owner, file.id), window.location.origin).href} />
				</FileActions>
			</TableCell>
		</TableRow>
	);
}

/**
 * A file sent on a message: its name, size, who sent it and when. It opens
 * where the chat serves it, as the message's own link does.
 */
function MessageFileRow({
	owner,
	file,
	now,
}: {
	owner: ResourceOwner;
	file: ListedMessageFile;
	now: Date;
}) {
	const author = file.author ?? (file.kind === "attachment" ? "Someone who left" : REMOVED_BOT);
	const details = [fileSizeLabel(file.size), author];
	const changedAt = fileTime(file.updatedAt, now);
	return (
		<TableRow className="relative">
			<TableCell className="w-full max-w-0">
				<FileLink
					render={<Link to={chatFileUrl(file.chatId, file.id)} target="_blank" rel="noreferrer" />}
					icon={<Paperclip />}
					name={file.name}
					details={details}
					changedAt={changedAt}
				/>
			</TableCell>
			<TableCell className="absolute inset-y-0 end-0 flex items-center">
				<FileActions label={`File actions for ${file.name}`}>
					<DropdownMenuItem
						render={ownerLink(owner, {
							page: "chat",
							chatId: file.chatId,
							message: file.messageId,
						})}
					>
						<MessageSquare aria-hidden /> Open chat
					</DropdownMenuItem>
					<CopyLinkItem href={chatFileUrl(file.chatId, file.id)} />
				</FileActions>
			</TableCell>
		</TableRow>
	);
}

/** The files, in list order, under the day each last changed. A day with none is left out. */
function byDay(files: readonly ListedFile[], now: Date) {
	return DAY_GROUPS.map((day) => ({
		day,
		files: files.filter((file) => dayGroup(new Date(file.updatedAt), now) === day),
	})).filter((group) => group.files.length > 0);
}

/** One day's file rows, under a rule below the day's heading, in a table the heading names. */
function FileDayGroup({ day, children }: { day: DayGroup; children: ReactNode }) {
	const headingId = useId();
	return (
		<Stack gap={2}>
			<Heading level={2} size="sm" id={headingId}>
				{day}
			</Heading>
			<Separator aria-hidden />
			<Table aria-labelledby={headingId}>
				<TableBody>{children}</TableBody>
			</Table>
		</Stack>
	);
}

/** When a file last changed: just the time today and yesterday, as the row's day group names the day, then the date. */
function fileTime(at: string, now: Date) {
	const changedAt = new Date(at);
	return (
		<time dateTime={at}>
			{dayGroup(changedAt, now) === "Earlier"
				? formatShortDate(changedAt, now)
				: formatClockTime(changedAt)}
		</time>
	);
}

/** The link fills the row so keyboard focus includes the icon, name and time. */
function FileLink({
	render,
	icon,
	name,
	details,
	changedAt,
}: {
	render: ReactElement;
	icon: ReactNode;
	name: string;
	details: readonly string[];
	changedAt: ReactNode;
}) {
	return (
		<Item
			size="xs"
			render={render}
			className="-m-1 w-auto flex-nowrap after:absolute after:inset-0"
		>
			<Row gap={2} className="me-8 min-w-0 flex-1">
				<EmptyMedia variant="icon">{icon}</EmptyMedia>
				<Stack className="min-w-0 flex-1">
					<Text weight="medium" className="truncate">
						{name}
					</Text>
					<Text tone="muted" className="flex flex-wrap gap-x-3">
						<SpacedText parts={details} className="truncate" />
						<span className="shrink-0 md:hidden">{changedAt}</span>
					</Text>
				</Stack>
				<Text tone="muted" className="shrink-0 max-md:hidden">
					{changedAt}
				</Text>
			</Row>
		</Item>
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
		onRename: resourcePermissions(owner).editFiles
			? (title: string) => rename.mutateAsync({ fileId, title })
			: undefined,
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
				<EmptyState title={hidden ? "File not found" : "Couldn't load file"}>
					{hidden ? "It may have been removed or you may have lost access." : API_DID_NOT_ANSWER}
				</EmptyState>
			</Stage>
		);
	}
	const file = ownersFile && shown.data;
	const listed = ownersFile && !isMessageFile(ownersFile) ? ownersFile : undefined;
	const loading = (openingEditor?: OpeningFileEditor) => (
		<FileStageView {...view} file={undefined} summary={listed} openingEditor={openingEditor} />
	);
	const openingFile = file ?? listed ?? fileFromChat(besideChat, projectId, shown.data, preview);
	const shownVersion = file?.shownVersion.number ?? version;
	const memberId =
		member?.id ?? (member === undefined && !sessionError ? besideChat?.memberId : undefined);
	if (
		openingFile &&
		isEditedLive(openingFile) &&
		(shownVersion === undefined || shownVersion === openingFile.version)
	) {
		if (!file && !besideChat)
			return loading(member ? openingFileEditor(openingFile.kind) : undefined);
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
					as={member ?? undefined}
					view={view}
				/>
			);
		}
		if (currentFile && member === undefined && !sessionError)
			return (
				<FileStageView
					{...view}
					file={currentFile}
					openingEditor={openingFileEditor(currentFile.kind)}
				/>
			);
	}
	return file ? <FileStageView {...view} file={file} /> : loading();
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
	shown: WrittenFile | undefined,
	preview: Pick<ReturnType<typeof useFile>, "data" | "error">,
): (FileChatFile & { version?: number }) | undefined {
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
						onImportRefused={controls.deletion?.onDelete}
					/>,
					live.state === "recovering",
				),
				presence: (
					<>
						<span ref={setPresenceSlot} className="flex items-center gap-2" />
						{panes.toggleChat}
					</>
				),
				// A phone's header has room for the title or the word beside it, and the title says more.
				status: <span ref={setStatusSlot} className="max-md:hidden" />,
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

function FileContentSkeleton({ kind }: { kind?: WrittenFile["kind"] }) {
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
	openingEditor,
	notice,
	deletion,
	onRename,
}: FileStageControls & {
	/** Nothing while its content loads. */
	file: WrittenFile | undefined;
	/** The file as its project lists it, which names it while its content loads. */
	summary?: ListedWrittenFile;
	/** Without it, the file is read, at the version shown. */
	live?: LiveEditingView;
	openingEditor?: OpeningFileEditor;
	notice?: ReactNode;
}) {
	const [confirmingDelete, setConfirmingDelete] = useState(false);
	const editing = Boolean(live || openingEditor);
	const bare = Boolean(live) || openingEditor?.bare;
	if (!file)
		return (
			<FileStageFrame
				navigation={navigation}
				file={summary}
				editing={editing}
				presence={openingEditor?.presence}
				bare={bare}
				exportMenu={<Skeleton aria-hidden className="h-7 w-24 max-md:size-11" />}
				history={<Skeleton aria-hidden className="size-7 max-md:size-11" />}
				onClose={onClose}
			>
				<span role="status" className="sr-only">
					Loading file
				</span>
				{/* Second, as a loaded file's content is, so a chat beside it stays mounted as that arrives. */}
				{openingEditor?.content ?? <FileContentSkeleton kind={summary?.kind} />}
			</FileStageFrame>
		);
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
	const downloadFile = () => {
		const content = readForExport?.();
		if (content === undefined) return;
		const { extension, type, formatContent } = kind.file;
		downloadBlob(new Blob([formatContent(content)], { type }), file.title, extension);
	};
	const exports: ExportOption[] = [
		...(live?.officeExports ?? []),
		{ ...KEPT_AS[file.kind], onSave: readForExport && downloadFile },
	];
	return (
		<FileStageFrame
			file={file}
			navigation={navigation}
			title={
				<FileTitle
					key={file.id}
					title={file.title}
					onRename={openingEditor ? undefined : onRename}
					onDelete={deletion ? () => setConfirmingDelete(true) : undefined}
				/>
			}
			editing={editing}
			present={live?.present}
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
					<span role="status" className="sr-only">
						Opening editor
					</span>
				) : (
					live?.status
				)
			}
			presence={openingEditor?.presence ?? live?.presence}
			bare={bare}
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
	navigation,
	title,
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
	file: ListedWrittenFile | undefined;
	navigation?: ReactNode;
	title?: ReactNode;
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
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	const Icon = file && FILE_KINDS[file.kind].Icon;
	const showPresent = editing && file?.kind === "slides";
	const FullScreenIcon = fullScreen ? Minimize2 : Maximize2;
	return (
		<Stage
			label={file?.title ?? "File"}
			navigation={navigation}
			icon={!navigation && Icon && <Icon aria-hidden size={16} />}
			title={title ?? file?.title ?? <span className="sr-only">File</span>}
			byline={navigation ? undefined : byline}
			note={note}
			fullScreen={{ on: desktop && fullScreen, onExit: () => setFullScreen(false) }}
			bare={bare}
			toolbar={
				<>
					{presence}
					{showPresent && <PresentButton onClick={present} />}
					{exportMenu}
					{/* Sets the controls for how the file is shown apart, at the row's end when the toolbar has its own. */}
					<span aria-hidden className="min-w-2 flex-1" />
					<IconButton
						label={fullScreen ? "Exit full screen" : "Full screen"}
						shape="square"
						onClick={() => setFullScreen(!fullScreen)}
						className="max-md:hidden"
					>
						<FullScreenIcon aria-hidden size={15} strokeWidth={1.75} />
					</IconButton>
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
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	const versionText = `v${shown.number} of ${file.version}`;
	const label = isCurrent
		? "Version history"
		: `Version history, version ${shown.number} of ${file.version}`;
	return (
		<DropdownMenu>
			{isCurrent || !desktop ? (
				<Row gap={1.5} className="shrink-0">
					{!isCurrent && (
						<Text aria-hidden size="sm" weight="medium">
							{versionText}
						</Text>
					)}
					<IconButton
						label={label}
						shape="square"
						floatsOnPhone
						disabled={versions.length === 0}
						render={<DropdownMenuTrigger />}
					>
						<History aria-hidden />
					</IconButton>
				</Row>
			) : (
				<Tooltip>
					<TooltipTrigger
						closeOnClick
						render={
							<DropdownMenuTrigger
								aria-label={label}
								disabled={versions.length === 0}
								render={<Button variant="ghost" size="sm" />}
							>
								<History aria-hidden data-icon="inline-start" />
								{versionText}
							</DropdownMenuTrigger>
						}
					/>
					<TooltipContent side="bottom">Version history</TooltipContent>
				</Tooltip>
			)}
			<DropdownMenuContent align="end" aria-label="Version history" className="w-auto">
				{versions.map((version) => (
					<DropdownMenuItem
						key={version.number}
						aria-current={version.number === shown.number ? "true" : undefined}
						onClick={() =>
							onVersionChange(version.number === file.version ? undefined : version.number)
						}
					>
						<Item size="xs" className="w-full">
							<ItemMedia>
								<Check aria-hidden className={cn(version.number !== shown.number && "invisible")} />
							</ItemMedia>
							<ItemContent className="gap-0">
								<ItemTitle>Version {version.number}</ItemTitle>
								<ItemDescription>
									{authorName(version.author, file.chatId === null && version.number === 1)}{" "}
									<time dateTime={version.createdAt}>
										{formatTimeAfterVerb(new Date(version.createdAt), now)}
									</time>
								</ItemDescription>
							</ItemContent>
						</Item>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
