import {
	disableSuggestChanges,
	enableSuggestChanges,
	isSuggestChangesEnabled,
} from "@handlewithcare/prosemirror-suggest-changes";
import { HocuspocusProvider, type onCloseParameters } from "@hocuspocus/provider";
import {
	LIVE_EDITOR_REFUSED_CLOSE_CODE,
	type LiveFileKind,
	MAX_FILE_IMAGE_BYTES,
} from "@sugabots/contracts";
import { LiveDocumentApi } from "@sugabots/contracts/http";
import {
	LIVE_DOCUMENT_CONTENT,
	LIVE_DOCUMENT_PARTICIPANT,
	LIVE_DOCUMENT_SCHEMA,
	type LiveDocumentParticipant,
	liveDocumentExtensions,
	liveDocumentParticipantSchema,
} from "@sugabots/contracts/live-document";
import { Extension, type Extensions } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";
import { Dropcursor } from "@tiptap/extensions/drop-cursor";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { type Editor, useEditor, useEditorState } from "@tiptap/react";
import { cn } from "cn";
import { Schema } from "effect";
import { HttpApiClient } from "effect/unstable/httpapi";
import { Check, ChevronDown, type LucideIcon, Pencil, PenLine, X } from "lucide-react";
import {
	type ComponentProps,
	type CSSProperties,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import { applyUpdate, Doc, encodeStateAsUpdate } from "yjs";
import { apiBaseUrl } from "@/lib/api-url.ts";
import { failureMessage } from "@/lib/failure.ts";
import { ImageNotKept } from "@/lib/file-import.ts";
import { fileImageSource } from "@/lib/files.ts";
import { Suggesting, suggestingAs } from "@/lib/suggesting.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { MemberAvatar } from "@/ui/avatar.tsx";
import { Button } from "@/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Tooltip } from "@/ui/tooltip.tsx";
import type { Range, TextKeys } from "./LiveDocumentBlocks.tsx";
import type { AskedBot } from "./live-editor-overlays.tsx";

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
export interface LiveFile {
	id: string;
	kind: LiveFileKind;
}

/**
 * How joining a file's live document stands: `opening` until the document
 * first arrives, `open` once it has, `unopened` when the socket closed
 * before it ever arrived, as when the API refuses the member or can't be
 * reached, and `refused` once the API has refused the editor as built for
 * another schema or kind than the file's, after which it stays closed. A
 * browser can't tell why an upgrade was refused, so `unopened` is all it
 * knows of a member the API won't let join; the editor keeps trying, and is
 * `open` once the document arrives.
 */
export type JoinState = "opening" | "open" | "unopened" | "refused";

/** A file's live document as this tab has joined it, with the file, which the editor on it takes its schema from. */
export interface JoinedDocument {
	provider: HocuspocusProvider;
	file: LiveFile;
	state: JoinState;
	readOnly: boolean;
}

export interface LiveEditing {
	joined: Omit<JoinedDocument, "state">;
	title: string;
	as: Editing;
	bot: AskedBot | undefined;
	onImport: (importFile: FileImport | undefined) => void;
	presenceSlot: HTMLElement | null;
	statusSlot: HTMLElement | null;
}

// A closed editor has no socket. Restore its unsaved changes after the same member
// next joins the same file and the server accepts this editor's schema.
const unsavedDocuments = new Map<string, Uint8Array>();

/**
 * Joins `file`'s live document for as long as it is on screen. The address
 * tells the API the schema and the kind of file this editor holds, and it
 * stops, rather than trying again, if the API refuses it for holding
 * another than the file's.
 */
export function useJoinedDocument(
	{ id, kind }: LiveFile,
	memberId: string,
): JoinedDocument | undefined {
	const [joined, setJoined] = useState<JoinedDocument>();
	const [generation, reconnect] = useState(0);
	useEffect(() => {
		const file = { id, kind };
		const draftKey = JSON.stringify([memberId, id, kind]);
		const provider = new HocuspocusProvider({
			url: liveDocumentAddress(file),
			name: id,
			document: new Doc(),
		});
		let accessAtSync: typeof provider.authorizedScope | "opening" = "opening";
		const stand = (state: JoinState) =>
			setJoined({ provider, file, state, readOnly: provider.authorizedScope === "readonly" });
		// A demoted editor can have local updates the server never received. Rejoin with a clean copy.
		provider.on("authenticated", () => {
			if (accessAtSync === "read-write" && provider.authorizedScope === "readonly") {
				accessAtSync = "opening";
				provider.disconnect();
				stand("opening");
				reconnect(generation + 1);
			}
		});
		provider.on("synced", () => {
			if (accessAtSync === "opening") {
				const draft = unsavedDocuments.get(draftKey);
				if (draft) {
					if (provider.authorizedScope !== "readonly") applyUpdate(provider.document, draft);
					unsavedDocuments.delete(draftKey);
				}
			}
			accessAtSync = provider.authorizedScope;
			stand("open");
		});
		provider.on("close", ({ event }: onCloseParameters) => {
			if (event.code === LIVE_EDITOR_REFUSED_CLOSE_CODE) {
				provider.disconnect();
				stand("refused");
				return;
			}
			if (accessAtSync === "opening") stand("unopened");
		});
		stand("opening");
		return () => {
			if (
				accessAtSync !== "opening" &&
				provider.authorizedScope !== "readonly" &&
				provider.hasUnsyncedChanges
			) {
				unsavedDocuments.set(draftKey, encodeStateAsUpdate(provider.document));
			}
			provider.destroy();
			provider.document.destroy();
			setJoined(undefined);
		};
	}, [id, kind, memberId, generation]);
	return joined?.file.id === id && joined.file.kind === kind ? joined : undefined;
}

const liveDocumentUrls = HttpApiClient.urlBuilder(LiveDocumentApi, { baseUrl: apiBaseUrl });

function liveDocumentAddress({ id, kind }: LiveFile) {
	// The API lets in only an editor built for the schema the file is kept in, and for its kind.
	const url = new URL(
		liveDocumentUrls.liveDocument.open({
			params: { fileId: id },
			query: { schema: LIVE_DOCUMENT_SCHEMA, kind },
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
}: {
	joined: LiveEditing["joined"];
	title: string;
	as: Editing;
	extensions: Extensions;
	/** The classes of the editable element. */
	className: string;
}) {
	const { provider, file } = joined;
	const slashKeys = useRef<TextKeys>(undefined);
	const [unreadable, setUnreadable] = useState(false);
	const editor = useEditor({
		editable: !joined.readOnly && !unreadable,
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
			Suggesting,
			Collaboration.configure({ document: provider.document, field: LIVE_DOCUMENT_CONTENT }),
			CollaborationCaret.configure({
				provider,
				user: {
					name: as.name,
					email: as.email,
					image: as.image,
					color: caretColor(as.name),
				} satisfies LiveDocumentParticipant,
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
	as,
	others,
	noun,
	presenceSlot,
	statusSlot,
}: {
	editor: Editor;
	provider: HocuspocusProvider;
	as: Editing;
	others: readonly Other[];
	noun: EditedNoun;
	/** Where the faces of the others are drawn: a place outside the page, such as its title bar. */
	presenceSlot: HTMLElement | null;
	/** Where it says whether everything typed is saved: a place outside the page, such as after its title. */
	statusSlot: HTMLElement | null;
}) {
	const [mode, setMode] = useEditingMode(editor, as);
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

function useEditingMode(editor: Editor, as: Editing) {
	useEffect(() => suggestingAs(editor, as.name), [editor, as.name]);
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
			<DropdownMenuContent align="end">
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

/** Something the member should know about the document, in a row across the top of it. */
export function Notice({ children }: { children: ReactNode }) {
	return (
		<div
			role="alert"
			className="flex items-center gap-3 border-border border-b bg-chip px-4 py-2 text-foreground text-xs"
		>
			{children}
		</div>
	);
}

/**
 * Says the editor has stopped, as the file holds content this editor can't,
 * or the API refused this editor as built for another, and how to get one
 * that can.
 */
export function OutOfDateNotice({ noun }: { noun: EditedNoun }) {
	return (
		<Notice>
			<span className="min-w-0 flex-1">
				This {noun} has content this tab can't show, so editing here is off. Reload to get the
				latest editor. Nothing in the {noun} was changed.
			</span>
			<Button size="sm" onClick={() => window.location.reload()}>
				Reload
			</Button>
		</Notice>
	);
}

/** Replaces what is being edited with a file's content, for everyone in it. */
export type FileImport = (file: File) => Promise<void>;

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
 * Gives `onImport`, while `editor` is up, how to replace what it edits with
 * a file's content by `importFile`, and `undefined` once it goes. Answers the
 * notice to show at the top of the page: what the last import left out, in
 * the words `importFile` answers, or why the file wasn't imported, until the
 * member dismisses it.
 */
export function useFileImport({
	editor,
	onImport,
	importFile,
	kind,
	noun,
}: {
	editor: Editor | null;
	onImport: (importFile: FileImport | undefined) => void;
	/** Replaces what `editor` edits with the file's content, answering what it left out, in words, when it left out anything. */
	importFile: (editor: Editor, file: File, signal: AbortSignal) => Promise<string | undefined>;
	kind: ImportedFileKind;
	noun: EditedNoun;
}): ReactNode {
	const [notice, setNotice] = useState<string>();
	useEffect(() => {
		if (!editor) return;
		const session = new AbortController();
		onImport(async (file) => {
			if (session.signal.aborted || editor.isDestroyed || !editor.isEditable) return;
			setNotice(undefined);
			try {
				const imported = await importFile(editor, file, session.signal);
				if (!session.signal.aborted) setNotice(imported);
			} catch (failure) {
				if (!session.signal.aborted) setNotice(importFailureInWords(failure, kind, noun));
			}
		});
		return () => {
			session.abort();
			onImport(undefined);
		};
	}, [editor, onImport, importFile, kind, noun]);
	if (!notice) return null;
	return (
		<Notice>
			<span className="min-w-0 flex-1">{notice}</span>
			<IconButton label="Dismiss" onClick={() => setNotice(undefined)}>
				<X aria-hidden />
			</IconButton>
		</Notice>
	);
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
	return `${which} left out. A ${noun} shows PNG, JPEG, GIF and WebP images of up to ${megabytes} MB, saved inside the file.`;
}

const BYTES_PER_MEGABYTE = 1024 * 1024;

/** Why a file wasn't imported, as the member is told it. */
function importFailureInWords(failure: unknown, kind: ImportedFileKind, noun: EditedNoun): string {
	const why =
		failure instanceof ImageNotKept
			? failureMessage(failure.cause)
			: `It couldn't be read as ${kind.readAs}`;
	return `The ${kind.name} wasn't imported, so the ${noun} is as it was. ${why}.`;
}

/** Everyone else in the document as a row of faces, each ringed in its caret's colour and named on hover. */
function Others({ others }: { others: readonly Other[] }) {
	if (others.length === 0) return null;
	return (
		<ul aria-label="Also here" className="m-0 mr-1 flex list-none items-center p-0">
			{others.map(({ clientId, participant }) => (
				<li key={clientId} className="-ml-1 first:ml-0">
					<Tooltip label={participant.name}>
						<Face participant={participant} size={OTHER_FACE_PX} className="border-2 border-list" />
					</Tooltip>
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
}

/** The field of a participant's state in which a deck's editor says which slide they are on. */
export const SLIDE_SHOWN = "slide";

/** Everyone else in the document, bots included. */
export function useOthers(provider: HocuspocusProvider): Other[] {
	const [others, setOthers] = useState<Other[]>([]);
	useEffect(() => {
		const awareness = provider.awareness;
		if (!awareness) return;
		const read = () =>
			setOthers(
				[...awareness.getStates()].flatMap(([clientId, state]) => {
					const participant = Schema.decodeUnknownOption(liveDocumentParticipantSchema)(
						state[LIVE_DOCUMENT_PARTICIPANT],
					);
					const slide: unknown = state[SLIDE_SHOWN];
					return clientId === awareness.clientID || participant._tag === "None"
						? []
						: [
								{
									clientId,
									participant: participant.value,
									slide: typeof slide === "number" ? slide : undefined,
								},
							];
				}),
			);
		read();
		awareness.on("change", read);
		return () => awareness.off("change", read);
	}, [provider]);
	return others;
}

/** A caret colour that stays the same for a name, so a member keeps theirs between visits. */
function caretColor(name: string) {
	let sum = 0;
	for (const character of name) sum += character.charCodeAt(0);
	return CARET_COLORS[sum % CARET_COLORS.length] ?? CARET_COLORS[0];
}

const CARET_COLORS = ["#7c3aed", "#db2777", "#ea580c", "#2563eb", "#059669"] as const;
