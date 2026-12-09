import {
	disableSuggestChanges,
	enableSuggestChanges,
	isSuggestChangesEnabled,
} from "@handlewithcare/prosemirror-suggest-changes";
import {
	HocuspocusProvider,
	type onCloseParameters,
	type onStatelessParameters,
} from "@hocuspocus/provider";
import {
	LIVE_EDITOR_REFUSED_CLOSE_CODE,
	LIVE_EDITOR_TOO_LARGE_CLOSE_CODE,
	type LiveFileKind,
	MAX_FILE_CONTENT_CHARACTERS,
	MAX_FILE_IMAGE_BYTES,
	type RichTextFileKind,
} from "@sugabots/contracts";
import { MAX_ARTBOARDS } from "@sugabots/contracts/boards";
import { FileContentTooLarge } from "@sugabots/contracts/errors/files";
import { LiveDocumentApi } from "@sugabots/contracts/http";
import { BOARD_CHANGE_REFUSED } from "@sugabots/contracts/live-board";
import {
	LIVE_DOCUMENT_CONTENT,
	LIVE_DOCUMENT_PARTICIPANT,
	LIVE_FILE_SIZE_LIMIT_REACHED,
	type LiveDocumentParticipant,
	liveDocumentExtensions,
	liveDocumentParticipantSchema,
	liveEditorSchemaNumber,
} from "@sugabots/contracts/live-document";
import {
	charactersOverEditLimit,
	liveDocumentSchema,
	textOfLiveDocument,
	textWithoutSuggestions,
} from "@sugabots/contracts/live-document-text";
import { uuidSchema } from "@sugabots/contracts/uuid";
import { Extension, type Extensions } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";
import { Dropcursor } from "@tiptap/extensions/drop-cursor";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { type Editor, useEditor, useEditorState } from "@tiptap/react";
import { ySyncPluginKey, yXmlFragmentToProsemirrorJSON } from "@tiptap/y-tiptap";
import { cn } from "cn";
import { Schema } from "effect";
import { HttpApiClient } from "effect/http-api";
import { Check, ChevronDown, type LucideIcon, Pencil, PenLine } from "lucide-react";
import {
	type ComponentProps,
	type CSSProperties,
	useEffect,
	useEffectEvent,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import type { Awareness } from "y-protocols/awareness";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { apiBaseUrl } from "@/lib/api-url.ts";
import { failureMessage } from "@/lib/failure.ts";
import { ImageNotKept } from "@/lib/file-import.ts";
import { FILE_KIND_DOWNLOADS } from "@/lib/file-kind-catalog.ts";
import { fileImageSource } from "@/lib/files.ts";
import { SUGGESTING_CORE_EXTENSIONS, suggestingAs } from "@/lib/suggesting.ts";
import { removeTablesWithoutCells } from "@/lib/tables-without-cells.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { MemberAvatar } from "@/ui/member-avatar.tsx";
import { Tip } from "@/ui/tip.tsx";
import { useToastActions } from "@/ui/toast.tsx";
import type { SuggestionsInChat } from "./FileChatSuggestions.tsx";
import type { AskedBot } from "./file-chat.ts";
import type { Range, TextKeys } from "./LiveDocumentBlocks.tsx";
import { Notice } from "./live-editor-notices.tsx";

/*
 * What every live editor has, whatever kind of file it edits: joining the
 * file's live document, the editor on it with everyone else's carets, who
 * else is in it, whether what is typed is saved, and how this member's
 * changes land. A document's editor (`LiveDocument.tsx`) and a deck's
 * (`LiveDeck.tsx`) are each built from these, with what floats over the text
 * (`live-editor-overlays.tsx`).
 */

/** Who the member is to the others in the document. */
export interface Editing {
	id: string;
	name: string;
	email: string;
	image?: string | null;
}

/** What the member calls the file being edited, as its notices and menus say it. */
export type EditedNoun = "document" | "deck";

/**
 * The file a live editor is on, with its kind, whose schema the editor
 * holds. It is one value so the editor can't hold one kind's schema while
 * joined to a file of another, which would delete, for everyone, whatever
 * that schema cannot hold.
 */
export interface LiveFile<Kind extends LiveFileKind = RichTextFileKind> {
	id: string;
	kind: Kind;
}

/**
 * A file starts `opening` and becomes `open` on its first sync. If the server
 * rejects an oversized update, `recovering` keeps the editor visible until the
 * saved content arrives. A socket that closes before sync is `unopened` and
 * retries. A schema or kind mismatch (`refused`) and an oversized initial
 * document (`tooLarge`) leave the editor closed.
 */
export type JoinState = "opening" | "open" | "recovering" | "unopened" | "refused" | "tooLarge";

/** A file's live document as this tab has joined it, with the file, which the editor on it takes its schema from. */
export interface JoinedDocument<Kind extends LiveFileKind = RichTextFileKind> {
	provider: HocuspocusProvider;
	file: LiveFile<Kind>;
	state: JoinState;
	readOnly: boolean;
}

export interface LiveEditing {
	joined: JoinedDocument;
	title: string;
	as: Editing;
	bot: AskedBot | undefined;
	onImport: (importFile: FileImport | undefined) => void;
	presenceSlot: HTMLElement | null;
	statusSlot: HTMLElement | null;
	onEditTooLarge?: ((action: "edit" | "paste", excess: number) => void) | undefined;
	/** Where the bots' suggestions are listed in the file's chat, while the chat is open. */
	suggestionsInChat: SuggestionsInChat | undefined;
}

// A closed editor has no socket. Restore its unsaved changes after the same member
// next joins the same file and the server accepts this editor's schema.
const unsavedDocuments = new Map<string, Uint8Array>();

/**
 * Joins `file`'s live document for as long as it is on screen. The address
 * tells the API the schema and the kind of file this editor holds, and it
 * stops if the API refuses it for holding another than the file's. After a refused change the editor rejoins the server's document.
 * Rich-text editors also offer the member their unsaved draft.
 */
export function useJoinedDocument<Kind extends LiveFileKind>(
	{ id, kind }: LiveFile<Kind>,
	memberId: string,
	/** Gets the member's unsaved draft when a rich-text file would pass the size limit, and none when a board change broke the board's rules. */
	onChangeRefused: (draft: { blob: Blob; extension: string } | undefined) => void,
): JoinedDocument<Kind> | undefined {
	const [joined, setJoined] = useState<JoinedDocument<Kind>>();
	const reportRefusal = useEffectEvent(onChangeRefused);
	useEffect(() => {
		const file = { id, kind };
		const draftKey = JSON.stringify([memberId, id, kind]);
		let held: HocuspocusProvider | undefined;
		let accessAtSync: HocuspocusProvider["authorizedScope"] | "opening";
		let active = join();
		function releaseHeld() {
			if (held) destroyEditorProvider(held);
			held = undefined;
		}
		function join(): HocuspocusProvider {
			const provider = new HocuspocusProvider({
				url: liveDocumentAddress(file),
				name: id,
				document: new Doc(),
			});
			if (kind !== "board") removeTablesWithoutCellsWhileEditing(provider, kind);
			const stand = (state: JoinState) =>
				setJoined({ provider, file, state, readOnly: provider.authorizedScope === "readonly" });
			accessAtSync = "opening";
			// Keep the file and chat on screen while fetching the state that won a concurrent edit.
			if (!held) stand("opening");
			provider.on("stateless", ({ payload }: onStatelessParameters) => {
				if (provider !== active) return;
				if (
					payload !== LIVE_FILE_SIZE_LIMIT_REACHED &&
					!(kind === "board" && payload === BOARD_CHANGE_REFUSED)
				)
					return;
				reportRefusal(kind === "board" ? undefined : unsavedFileDraft(provider.document, kind));
				provider.detach();
				provider.disconnect();
				if (kind !== "board" && accessAtSync === "read-write") {
					held = provider;
					stand("recovering");
				} else {
					destroyEditorProvider(provider);
				}
				active = join();
			});
			provider.on("authenticated", () => {
				if (accessAtSync === "read-write" && provider.authorizedScope === "readonly") {
					destroyEditorProvider(provider);
					active = join();
				}
			});
			provider.on("synced", () => {
				if (accessAtSync === "opening") {
					const draft = unsavedDocuments.get(draftKey);
					if (draft) {
						unsavedDocuments.delete(draftKey);
						if (provider.authorizedScope !== "readonly") applyUpdate(provider.document, draft);
					}
				}
				accessAtSync = provider.authorizedScope;
				stand("open");
				releaseHeld();
			});
			provider.on("close", ({ event }: onCloseParameters) => {
				if (
					event.code === LIVE_EDITOR_REFUSED_CLOSE_CODE ||
					event.code === LIVE_EDITOR_TOO_LARGE_CLOSE_CODE
				) {
					provider.disconnect();
					stand(event.code === LIVE_EDITOR_TOO_LARGE_CLOSE_CODE ? "tooLarge" : "refused");
					releaseHeld();
				} else if (accessAtSync === "opening") {
					stand("unopened");
					releaseHeld();
				}
			});
			return provider;
		}
		return () => {
			if (
				accessAtSync !== "opening" &&
				active.authorizedScope !== "readonly" &&
				active.hasUnsyncedChanges
			) {
				unsavedDocuments.set(draftKey, encodeStateAsUpdate(active.document));
			}
			destroyEditorProvider(active);
			releaseHeld();
			setJoined(undefined);
		};
	}, [id, kind, memberId]);
	return joined?.file.id === id && joined.file.kind === kind ? joined : undefined;
}

/**
 * From now on, has `provider`'s copy of a file of `kind` remove each table
 * on a deck's slide that members' changes at once leave without cells, while
 * the server lets this member change the file (`removeTablesWithoutCells`).
 * Call it before an editor joins the copy, so the removals come before the
 * editor reads a change. The server says whether the member may change the
 * file before it sends any of it. A member who may only read keeps their
 * copy as the server's: an editor's removal reaches them as any other change
 * does, and the server would refuse theirs.
 */
export function removeTablesWithoutCellsWhileEditing(
	provider: Pick<HocuspocusProvider, "document" | "authorizedScope">,
	kind: RichTextFileKind,
): void {
	// Only a deck's tables have rows and columns that members delete, and so can empty at once.
	if (kind !== "slides") return;
	removeTablesWithoutCells(provider.document, () => provider.authorizedScope === "read-write");
}

/** Reads a complete snapshot or throws. Converting through JSON leaves unreadable nodes intact in the shared document. */
export function readLiveDocument(document: Doc, kind: RichTextFileKind) {
	const fragment = document.getXmlFragment(LIVE_DOCUMENT_CONTENT);
	const node = liveDocumentSchema(kind).nodeFromJSON(yXmlFragmentToProsemirrorJSON(fragment));
	node.check();
	return node;
}

/** Captures the local content, including pending suggestions, before its provider is released. */
function unsavedFileDraft(document: Doc, kind: RichTextFileKind) {
	try {
		const node = readLiveDocument(document, kind);
		const { type, extension } = FILE_KIND_DOWNLOADS[kind];
		return { blob: new Blob([textOfLiveDocument(node)], { type }), extension };
	} catch {
		// A newer editor may have written content this schema cannot export. Keep its original bytes.
		const bytes = Uint8Array.from(encodeStateAsUpdate(document));
		return { blob: new Blob([bytes], { type: "application/octet-stream" }), extension: "yjs" };
	}
}

function destroyEditorProvider(provider: HocuspocusProvider) {
	provider.destroy();
	provider.document.destroy();
}

const liveDocumentUrls = HttpApiClient.urlBuilder(LiveDocumentApi, { baseUrl: apiBaseUrl });

function liveDocumentAddress({ id, kind }: { id: string; kind: LiveFileKind }) {
	// The API lets in only an editor built for the schema the file is kept in, and for its kind.
	const url = new URL(
		liveDocumentUrls.liveDocument.open({
			params: { fileId: id },
			query: { schema: liveEditorSchemaNumber(kind), kind },
		}),
	);
	url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
	return url.href;
}

/**
 * The editor on the file `joined` is the live document of, holding the
 * schema of its kind, with what every live editor holds and `extensions`,
 * what this kind's holds besides. `outOfDate` turns true, and the editor stops
 * editing, when the file holds content outside its schema.
 */
export function useLiveEditor({
	joined,
	title,
	as,
	extensions,
	className,
	onEditTooLarge,
}: {
	joined: LiveEditing["joined"];
	title: string;
	as: Editing;
	extensions: Extensions;
	/** The classes of the editable element. */
	className: string;
	onEditTooLarge?: LiveEditing["onEditTooLarge"];
}) {
	const { provider, file } = joined;
	const slashKeys = useRef<TextKeys>(undefined);
	const [unreadable, setUnreadable] = useState(false);
	const currentMember = useRef(as);
	useLayoutEffect(() => {
		currentMember.current = as;
	}, [as]);
	const editor = useEditor({
		editable: !joined.readOnly && !unreadable,
		enableCoreExtensions: SUGGESTING_CORE_EXTENSIONS,
		extensions: [
			...liveDocumentExtensions({
				kind: file.kind,
				undo: false,
				// The file's own kept images are the only ones it loads.
				ownImages: { file: { fileId: file.id }, source: fileImageSource },
			}),
			EditTarget,
			...extensions,
			DropLine,
			suggestingAs(() => currentMember.current),
			limitFileEdits(onEditTooLarge),
			Collaboration.configure({ document: provider.document, field: LIVE_DOCUMENT_CONTENT }),
			CollaborationCaret.configure({
				provider,
				user: memberParticipant(as),
			}),
		],
		editorProps: {
			attributes: { class: className, "aria-label": title },
			handleKeyDown: (_view, event) => slashKeys.current?.(event) ?? false,
		},
		// Without this the sync layer deletes, for everyone, whatever this editor's schema cannot hold.
		// With it, such content stops this editor instead: it leaves the document and says to reload.
		enableContentCheck: true,
		onContentError: ({ editor: stopped, disableCollaboration }) => {
			disableCollaboration();
			stopped.setEditable(false);
			setUnreadable(true);
		},
	});
	return { editor, slashKeys, outOfDate: unreadable };
}

function limitFileEdits(onRefused: LiveEditing["onEditTooLarge"]) {
	return Extension.create({
		name: "fileSizeLimit",
		// Measure after suggestingAs (default priority 100) has marked the member's edits as suggestions.
		priority: 90,
		dispatchTransaction({ transaction, next }) {
			// Yjs has already applied incoming changes and collaborative undo/redo. The server
			// checks them against the shared document; a refusal offers the complete local draft.
			if (!transaction.docChanged || transaction.getMeta(ySyncPluginKey)?.isChangeOrigin)
				return next(transaction);
			const excess = charactersOverEditLimit(textWithoutSuggestions(transaction.doc), () =>
				textWithoutSuggestions(transaction.before),
			);
			if (!excess) return next(transaction);
			if (transaction.getMeta("uiEvent") === "import") {
				throw new FileContentTooLarge({ maxCharacters: MAX_FILE_CONTENT_CHARACTERS });
			}
			onRefused?.(transaction.getMeta("paste") === true ? "paste" : "edit", excess);
		},
	});
}

/** Shows where a block being dragged will land, as a line the style sheet colours. */
const DropLine = Dropcursor.configure({ color: false, width: 3, class: "drop-line" });

/** Carries the text a request is about, or `null` once the request is sent or dropped. */
export const editTarget = new PluginKey<DecorationSet>("editTarget");

/**
 * Keeps the text a request is about marked while the member writes their
 * instruction, when the selection itself has moved into the box.
 */
const EditTarget = Extension.create({
	name: "editTarget",
	addProseMirrorPlugins() {
		return [
			new Plugin({
				key: editTarget,
				state: {
					init: () => DecorationSet.empty,
					apply(transaction, marked) {
						const target: Range | null | undefined = transaction.getMeta(editTarget);
						if (target === null) return DecorationSet.empty;
						if (target === undefined) return marked.map(transaction.mapping, transaction.doc);
						return DecorationSet.create(transaction.doc, [
							Decoration.inline(target.from, target.to, { class: "edit-target" }),
						]);
					},
				},
				props: {
					decorations: (state) => editTarget.getState(state),
				},
			}),
		];
	},
});

/**
 * What goes in the bar above the file while it is edited: the faces of
 * everyone else in it and how this member's changes land, in `presenceSlot`,
 * and whether everything typed is saved, in `statusSlot`.
 */
export function EditorBar({
	editor,
	provider,
	others,
	noun,
	presenceSlot,
	statusSlot,
}: {
	editor: Editor;
	provider: HocuspocusProvider;
	others: readonly Other[];
	noun: EditedNoun;
	/** Where the faces of the others are drawn: a place outside the page, such as its title bar. */
	presenceSlot: HTMLElement | null;
	/** Where it says whether everything typed is saved: a place outside the page, such as after its title. */
	statusSlot: HTMLElement | null;
}) {
	const [mode, setMode] = useEditingMode(editor);
	const saved = useSaved(provider);
	const [offline, setOffline] = useState(false);
	useEffect(() => {
		const lost = () => setOffline(true);
		const joined = () => setOffline(false);
		provider.on("close", lost);
		provider.on("synced", joined);
		return () => {
			provider.off("close", lost);
			provider.off("synced", joined);
		};
	}, [provider]);
	return (
		<>
			{editor.isEditable && offline && !saved && (
				<Notice>
					Your changes are waiting in this tab. If you leave this file, reopen it here to finish
					saving.
				</Notice>
			)}
			{presenceSlot &&
				createPortal(
					<>
						<Others others={others} />
						{editor.isEditable && <EditingModePicker mode={mode} noun={noun} onChange={setMode} />}
					</>,
					presenceSlot,
				)}
			{statusSlot &&
				createPortal(
					provider.authorizedScope === "readonly" ? "View only" : saved ? "Saved" : "Saving",
					statusSlot,
				)}
		</>
	);
}

/** How a member's own changes land: made at once, or left as suggestions for the others to accept. */
type EditingMode = "editing" | "suggesting";

const EDITING_MODES: Record<
	EditingMode,
	{ label: string; description: (noun: EditedNoun) => string; Icon: LucideIcon }
> = {
	editing: {
		label: "Editing",
		description: (noun) => `Change the ${noun} directly.`,
		Icon: Pencil,
	},
	suggesting: {
		label: "Suggesting",
		description: () => "Your changes wait for someone to accept them.",
		Icon: PenLine,
	},
};

function useEditingMode(editor: Editor) {
	const suggesting = useEditorState({
		editor,
		selector: ({ editor: current }) => isSuggestChangesEnabled(current.state),
	});
	const mode: EditingMode = suggesting ? "suggesting" : "editing";
	function setMode(chosen: EditingMode) {
		const change = chosen === "suggesting" ? enableSuggestChanges : disableSuggestChanges;
		change(editor.state, editor.view.dispatch);
		editor.commands.focus();
	}
	return [mode, setMode] as const;
}

/** Chooses how this member's changes land, beside the faces of who else is here. */
function EditingModePicker({
	mode,
	noun,
	onChange,
}: {
	mode: EditingMode;
	noun: EditedNoun;
	onChange: (mode: EditingMode) => void;
}) {
	const { label, Icon } = EDITING_MODES[mode];
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				className={cn(
					"focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm pr-1.5 pl-2 text-xs transition-colors",
					// Suggesting is lit, so nobody types thinking they are changing the document.
					mode === "suggesting"
						? "bg-suggestion/15 font-medium text-suggestion hover:bg-suggestion/25"
						: "text-soft-foreground hover:bg-hover data-popup-open:bg-hover",
				)}
			>
				<Icon aria-hidden size={13} />
				{label}
				<ChevronDown aria-hidden size={12} className="opacity-70" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto">
				{(["editing", "suggesting"] as const).map((option) => {
					const { label: name, description, Icon: OptionIcon } = EDITING_MODES[option];
					return (
						<DropdownMenuItem key={option} onClick={() => onChange(option)}>
							<OptionIcon aria-hidden />
							<span className="flex flex-1 flex-col">
								{name}
								<span className="text-muted-foreground text-xs">{description(noun)}</span>
							</span>
							<Check aria-hidden className={option === mode ? undefined : "invisible"} />
						</DropdownMenuItem>
					);
				})}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Whether everything typed here has reached the API, which keeps the document. */
function useSaved(provider: HocuspocusProvider) {
	const [saved, setSaved] = useState(!provider.hasUnsyncedChanges);
	useEffect(() => {
		const read = () => setSaved(!provider.hasUnsyncedChanges);
		read();
		provider.on("unsyncedChanges", read);
		return () => {
			provider.off("unsyncedChanges", read);
		};
	}, [provider]);
	return saved;
}

/**
 * Replaces what is being edited with a file's content, for everyone in it,
 * answering how that ended: `refused` when the file couldn't be read or was
 * too large, which a notice tells the member, and `abandoned` when the
 * editor was busy with another import, or went, before it finished.
 */
export type FileImport = (file: File) => Promise<"imported" | "refused" | "abandoned">;

/** Starts presenting the deck being edited, from the slide on its stage. */
export type Present = () => void;

/** A kind of file whose content can replace what is edited, as the member is told of it. */
export interface ImportedFileKind {
	/** What the file is called, such as "Word file". */
	name: string;
	/** What the file is when it can be read, such as "a Word document". */
	readAs: string;
}

/**
 * Registers the import while the editor is open. Its toast reports completion
 * once the live edit has synced, or explains a failed or partial import.
 */
export function useFileImport({
	editor,
	joined,
	outOfDate,
	onImport,
	importFile,
	kind,
}: {
	editor: Editor | null;
	joined: JoinedDocument;
	outOfDate: boolean;
	onImport: (importFile: FileImport | undefined) => void;
	/** Resolves with a description of anything left out, or rejects if the file wasn't imported. */
	importFile: (editor: Editor, file: File, signal: AbortSignal) => Promise<string | undefined>;
	kind: ImportedFileKind;
}): void {
	const { add, close, update } = useToastActions();
	const id = useId();
	const { provider } = joined;
	const canImport = joined.state === "open" && !joined.readOnly && !outOfDate;
	useEffect(() => {
		if (!editor || !canImport) return;
		const session = new AbortController();
		let importing = false;
		onImport(async (file) => {
			if (importing || session.signal.aborted || editor.isDestroyed || !editor.isEditable) {
				return "abandoned";
			}
			importing = true;
			add({ id, type: "loading", priority: "low", title: file.name, description: "Importing" });
			try {
				const leftOut = await importFile(editor, file, session.signal);
				if (session.signal.aborted) return "imported";
				if (provider.hasUnsyncedChanges) {
					update(id, { description: "Saving" });
					await waitForFileSave(provider, session.signal);
				}
				if (session.signal.aborted) return "imported";
				// A member who dismissed progress still needs to know if the import lost content or failed.
				if (leftOut) {
					add({
						id,
						type: "warning",
						title: `Imported ${file.name}`,
						description: leftOut,
						timeout: 0,
					});
					return "imported";
				}
				update(id, {
					type: "success",
					title: file.name,
					description: "Imported",
					timeout: undefined,
				});
				return "imported";
			} catch (failure) {
				if (session.signal.aborted) return "abandoned";
				add({
					id,
					type: "error",
					priority: "high",
					timeout: 0,
					title: "Nothing was imported",
					description:
						failure instanceof ImageNotKept
							? failureMessage(failure.cause)
							: failure instanceof FileContentTooLarge
								? `Shorten or split the file you're importing. The limit is ${failure.maxCharacters.toLocaleString("en")} characters.`
								: `Couldn't read this file as ${kind.readAs}.`,
				});
				return "refused";
			} finally {
				importing = false;
			}
		});
		return () => {
			session.abort();
			// Progress goes with the editor. How an import ended stays: a member who left the file still reads it.
			if (importing) close(id);
			onImport(undefined);
		};
	}, [editor, canImport, provider, onImport, importFile, kind, add, close, update, id]);
}

function waitForFileSave(provider: HocuspocusProvider, signal: AbortSignal) {
	if (!provider.hasUnsyncedChanges || signal.aborted) return;
	return new Promise<void>((resolve) => {
		const finish = () => {
			provider.off("unsyncedChanges", onChange);
			signal.removeEventListener("abort", finish);
			resolve();
		};
		const onChange = () => {
			if (!provider.hasUnsyncedChanges) finish();
		};
		provider.on("unsyncedChanges", onChange);
		signal.addEventListener("abort", finish, { once: true });
	});
}

/** That an import left out `count` images, and which images what is edited shows, as the member is told it. */
export function imagesLeftOutInWords(
	count: number,
	kind: ImportedFileKind,
	noun: EditedNoun,
): string {
	const which =
		count === 1 ? `1 image in the ${kind.name} was` : `${count} images in the ${kind.name} were`;
	const megabytes = MAX_FILE_IMAGE_BYTES / BYTES_PER_MEGABYTE;
	const formats =
		noun === "deck" ? "PNG, JPEG, GIF, WebP and static SVG" : "PNG, JPEG, GIF and WebP";
	return `${which} left out. A ${noun} shows ${formats} images of up to ${megabytes} MB, saved inside the file.`;
}

const BYTES_PER_MEGABYTE = 1024 * 1024;

/** Everyone else in the document as a row of faces, each ringed in its caret's colour and named on hover. */
export function Others({ others }: { others: readonly Other[] }) {
	if (others.length === 0) return null;
	return (
		<ul aria-label="Also here" className="m-0 mr-1 flex list-none items-center p-0">
			{others.map(({ clientId, participant }) => (
				<li key={clientId} className="-ml-1 first:ml-0">
					<Tip label={participant.name}>
						<Face participant={participant} size={OTHER_FACE_PX} className="border-2 border-list" />
					</Tip>
				</li>
			))}
		</ul>
	);
}

const OTHER_FACE_PX = 22;

/**
 * Someone's face, ringed in their caret's colour and named for assistive
 * technology. It takes a tooltip's trigger props, so it can be one.
 */
export function Face({
	participant,
	size,
	className,
	...props
}: ComponentProps<"span"> & { participant: LiveDocumentParticipant; size: number }) {
	return (
		<span
			role="img"
			aria-label={participant.name}
			{...props}
			style={{ "--tw-ring-color": participant.color } as CSSProperties}
			// The faces name themselves natively on hover, which would show beside a tooltip.
			className={cn("block rounded-full ring-2 [&>*]:pointer-events-none", className)}
		>
			{participant.bot ? (
				<BotAvatar {...participant.bot} size={size} />
			) : (
				<MemberAvatar member={{ ...participant, email: participant.email ?? "" }} size={size} />
			)}
		</span>
	);
}

/** Someone else in the document, by the tab they are in: one member in two windows is two. */
export interface Other {
	clientId: number;
	participant: LiveDocumentParticipant;
	/** The slide they have in front of them, in a deck, as their editor says. */
	slide: number | undefined;
	cursor?: { x: number; y: number };
	selectedArtboards?: readonly string[];
}

/** The field of a participant's state in which a deck's editor says which slide they are on. */
export const SLIDE_SHOWN = "slide";

/** Everyone else in the document, bots included. */
export function useOthers(provider: HocuspocusProvider): Other[] {
	return useAwarenessOthers(provider.awareness);
}

const boardCursor = Schema.decodeUnknownOption(
	Schema.Struct({ x: Schema.Finite, y: Schema.Finite }),
);
const selectedIds = Schema.decodeUnknownOption(Schema.Array(uuidSchema));

export function useAwarenessOthers(awareness: Awareness | null): Other[] {
	const [others, setOthers] = useState<Other[]>([]);
	useEffect(() => {
		if (!awareness) return;
		const read = () =>
			setOthers(
				[...awareness.getStates()].flatMap(([clientId, state]) => {
					const participant = Schema.decodeUnknownOption(liveDocumentParticipantSchema)(
						state[LIVE_DOCUMENT_PARTICIPANT],
					);
					const cursor = boardCursor(state.boardCursor);
					const ids: unknown = state.selectedArtboards;
					const selection = selectedIds(
						Array.isArray(ids) && ids.length <= MAX_ARTBOARDS ? ids : [],
					);
					const slide: unknown = state[SLIDE_SHOWN];
					return clientId === awareness.clientID || participant._tag === "None"
						? []
						: [
								{
									clientId,
									participant: participant.value,
									...(cursor._tag === "Some" && { cursor: cursor.value }),
									...(selection._tag === "Some" && { selectedArtboards: selection.value }),
									slide: typeof slide === "number" ? slide : undefined,
								},
							];
				}),
			);
		read();
		const changed = ({
			added,
			updated,
			removed,
		}: {
			added: number[];
			updated: number[];
			removed: number[];
		}) => {
			if ([...added, ...updated, ...removed].some((id) => id !== awareness.clientID)) read();
		};
		awareness.on("change", changed);
		return () => awareness.off("change", changed);
	}, [awareness]);
	return others;
}

export function memberParticipant({ name, email, image }: Editing): LiveDocumentParticipant {
	return { name, email, image, color: caretColor(name) };
}

/** A caret colour that stays the same for a name, so a member keeps theirs between visits. */
function caretColor(name: string) {
	let sum = 0;
	for (const character of name) sum += character.charCodeAt(0);
	return CARET_COLORS[sum % CARET_COLORS.length] ?? CARET_COLORS[0];
}

const CARET_COLORS = ["#7c3aed", "#db2777", "#ea580c", "#2563eb", "#059669"] as const;
