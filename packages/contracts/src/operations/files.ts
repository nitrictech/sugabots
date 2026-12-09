import { Schema, Stream } from "effect";
import { artboardPatchSchema } from "../artboard-patch.ts";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "../attachments.ts";
import { artboardSchema, MAX_ARTBOARDS, MAX_STICKY_NOTES, stickyNoteSchema } from "../boards.ts";
import { ChatFileNotFound } from "../errors/chat-reads.ts";
import {
	BotHasNoModel,
	FileTooLarge,
	MessageRetryKeyConflict,
	UnsentAttachmentsNotFound,
	UploadInterrupted,
} from "../errors/chats.ts";
import {
	ArtboardPatchRefused,
	BoardChangeRefused,
	DeckHtmlRefused,
	DeckHtmlUnreadable,
	EverySlideSkipped,
	FileContentTooLarge,
	FileEditTextUnmatched,
	FileExportBusy,
	FileImageNotFound,
	FileImageNotOfType,
	FileImagesFull,
	FileKindFixed,
	FileStale,
	InvalidFileWrite,
	LiveDocumentUnreadable,
	LiveEditorRefused,
	PowerPointTablesTooLarge,
	SlidePictureExportFailed,
	SuggestionBlocked,
	WordExportFailed,
} from "../errors/files.ts";
import {
	ActionForbidden,
	ApprovalNeeded,
	ApprovalRefused,
	BotCannotReach,
	ResourceHidden,
	TurnEnded,
} from "../errors/proofs.ts";
import { TurnExecutionSuperseded } from "../errors/turns.ts";
import {
	FILE_EDIT_TOOL,
	FILE_LIST_TOOL,
	FILE_READ_TOOL,
	FILE_WRITE_TOOL,
	fileContentSchema,
	fileImageTypeSchema,
	fileTitleSchema,
	fileWriteOutcomeSchema,
	liveEditorQuerySchema,
	MAX_FILE_CONTENT_CHARACTERS,
	RICH_TEXT_FILE_KINDS,
	writtenFileKindSchema,
} from "../files.ts";
import { messageSchema, newMessageSchema } from "../messages.ts";
import { isoTimestampSchema } from "../timestamps.ts";
import { uuidOrStringSchema, uuidSchema } from "../uuid.ts";
import { fileBytesSchema } from "./chat-reads.ts";
import { uploadedBytesSchema } from "./chats.ts";
import { OperationContract } from "./operation.ts";

export const editImageAttachmentSchema = Schema.Struct({
	imageAttachment: uuidSchema,
	alt: fileContentSchema,
});

const fileId = uuidSchema.annotate({
	description: "The file's id, from file_list or the write that made it",
});
const baseVersion = Schema.Int.check(Schema.isGreaterThan(0)).annotate({
	description: "The version your change is based on, from file_read or your last write.",
});
const fileListing = Schema.Struct({
	fileId,
	kind: writtenFileKindSchema,
	title: Schema.String,
	version: baseVersion,
	updatedAt: isoTimestampSchema,
});

/** One slide of a deck as its HTML is written, for the model to follow. */
const EXAMPLE_SLIDE = `<section data-slide data-layout="bullets" style="background: #f8fafc">
  <div data-slide-body>
    <div data-slide-box data-role="title" style="left: 80px; top: 64px; width: 800px; height: 48px">
      <h2>Launch goals</h2>
    </div>
    <div data-slide-box data-role="body" style="left: 80px; top: 144px; width: 560px; height: 332px">
      <ul><li><p>Ship on <strong>Friday</strong></p></li><li><p>Tell support first</p></li></ul>
    </div>
    <div data-slide-box data-vertical-align="middle" style="left: 680px; top: 144px; width: 200px; height: 96px; background: #0f766e; padding: 12px 16px">
      <p style="text-align: center"><span style="color: #ffffff; font-size: 28px">On track</span></p>
    </div>
  </div>
  <aside data-speaker-notes>
    <p>Start with the date.</p>
  </aside>
</section>`;

/**
 * The styles a deck keeps, which are all it keeps of CSS (see `live-slides.ts`
 * and `slide-text-style.ts`). A bot is told them when it writes a deck, and
 * again when a change it made asked only for styles a deck doesn't keep.
 */
export const DECK_STYLES =
	'a slide\'s `background` on its section; a box\'s `left`, `top`, `width`, `height`, `background`, `border` (as `2px solid #334155`), `padding` and `transform: rotate(-5deg)`, with `data-vertical-align="middle"` or `"bottom"` to sit its text lower; text\'s `color`, `font-family` and `font-size` on a `<span>`; and `text-align` and `line-height` on a paragraph or heading. Use a multiple or percentage for line-height (for example line-height: 1.4), px for lengths and solid colors: hex, `rgb()` or a name';

/** How a deck is written, for file_write to tell the model. */
const SLIDES_RULES = `A \`slides\` deck is HTML: its slides alone, a \`<section data-slide>\` for each, in order, with no doctype, \`<html>\`, \`<head>\`, \`<body>\`, \`<style>\` or \`<script>\` (those are ignored). A slide is 960 x 540 px. Its boxes go in a \`<div data-slide-body>\`, each a \`<div data-slide-box>\` placed by \`left\`, \`top\`, \`width\` and \`height\` in its \`style\`; later boxes are drawn over earlier ones. A box holds what a document does, as HTML: headings, paragraphs, lists, a small table, a quote, and images as \`<img alt="what it shows" data-address="…">\`; keep an image's \`data-address\` as you read it, as an image from anywhere else shows only its \`alt\`. Reuse only \`<img>\` tags already in the deck and add new pictures with file_edit's imageAttachment, which writes the tag. To preserve a drawing's colors, embed a posted static SVG using file_edit with imageAttachment. For an SVG you drew on your computer, share_file returns the file ID to use. An editable shape uses one fill and one stroke for all its paths. Write it as an \`<svg viewBox="0 0 W H">\` holding a \`<path>\` with its \`fill\`, \`stroke\` and \`stroke-width\`, first in its box, W and H the box's width and height. \`data-role\` on a box says what it is for, which styles its text: \`title\`, \`subtitle\`, \`body\`, \`leftColumn\`, \`rightColumn\`, \`text\`, \`image\`, \`label\`, \`quote\`, \`attribution\` or \`table\`; leave it out for anything else, such as a shape. A slide's \`data-layout\` is the template it was laid out by, which places these roles: \`title\` (title, subtitle), \`bullets\` (title, body), \`columns\` (title, leftColumn, rightColumn), \`image\` (title, text, image), \`section\` (label, title), \`quote\` (quote, attribution), \`table\` (title, table) or \`blank\` (none). A box with a role and no position goes where its slide's layout puts that role; changing \`data-layout\` alone moves nothing. \`data-skipped\` on a slide keeps it in the deck but skips it when the deck is presented and leaves it out of the deck's PDF; keep it as you read it unless asked to change which slides are skipped. Style with inline CSS, of which a deck keeps only this, never classes, \`border-radius\`, \`opacity\`, shadows or gradients: ${DECK_STYLES}. A title slide's title is an \`<h1>\`, other slides' an \`<h2>\`. What the speaker says over a slide goes after its body, as paragraphs in an \`<aside data-speaker-notes>\`. For example:\n\n${EXAMPLE_SLIDE}\n\nLay slides out as a designer would: keep text inside its box and every box inside the slide, at least 64 px from its edges; never overlap boxes that hold text; and keep a slide to a heading and three to five short points, splitting anything longer across slides.`;

/** How each kind is written, for file_write to tell the model. */
const DESIGN_SYSTEM_RULES = `A design-system file is JSON, e.g. {"guidelines":"# Brand","tokens":{"colors":{"ink":"#222"},"fonts":{"body":"Georgia, serif"},"spacing":{"sm":"8px"},"radii":{"card":"1rem"}}}. Use up to 100000 characters of markdown for guidelines and optionally add fontSizes. Each group holds up to 128 tokens, with names up to 64 characters and values up to 256. Use lowercase token names starting with a letter, then letters, digits or hyphens. Use hex, RGB, HSL or named colors, comma-separated font families and px/rem/em lengths. Artboards use --color-<name>, --font-<role>, --space-<name>, --radius-<name> and --text-size-<name> (fontSizes) as CSS custom properties.`;

const KIND_RULES = `${DESIGN_SYSTEM_RULES} A \`markdown\` file is markdown with \`#\` headings. ${SLIDES_RULES} An \`html\` page is a complete HTML document, shown in the chat under your reply as well as on its own, so it suits charts, tables and small interactive tools. Make it responsive: it is shown in the chat, opened large beside it and on phones, from about 360px to 1200px wide, so use fluid widths with no fixed or maximum width of its own, let rows wrap or stack when narrow, and size charts and canvases to their container, redrawing when it resizes. It is drawn on the chat's own ground with the app's theme, so it looks part of the chat: leave the page background transparent, add no outer card or border of your own, and color it with the app's CSS variables, which follow light and dark mode: --foreground, --body-foreground, --muted-foreground, --subtle-foreground for text; --card, --panel, --chip, --hover for surfaces; --border, --border-strong; --primary, --link, --success-text, --destructive-text, --warning for accents; and --font-sans, --font-mono. It runs in an isolated frame with no network access except scripts from https://cdn.jsdelivr.net (such as Chart.js), so inline its CSS and embed its data.`;

const readErrors = [ResourceHidden, BotCannotReach, ApprovalNeeded, ApprovalRefused] as const;
const writeErrors = [
	...readErrors,
	BoardChangeRefused,
	LiveDocumentUnreadable,
	ActionForbidden,
	TurnEnded,
	TurnExecutionSuperseded,
	FileStale,
	FileContentTooLarge,
	SuggestionBlocked,
	DeckHtmlRefused,
	FileTooLarge,
] as const;

const modelOnly = {
	kind: "heldBack",
	reason: "This tool acts in the bot's turn. Members use the project and chat file endpoints.",
} as const;
/**
 * The file tools need no approval, but a personal bot, and a turn that
 * inherits its rule through a brief, asks before writing (`personalBotAsks`).
 * A personal bot's webhook or GitHub run asks before every call.
 */
const inTurn = { kind: "offered", offeredIn: "everywhere", approval: { kind: "never" } } as const;

const contentOriginOnly = {
	kind: "heldBack",
	reason: "Only the content origin serves pages from their secret addresses.",
} as const;

/** A file members edit live, by its id; one that is no id is refused as one nobody reaches. */
const aLiveFile = Schema.Struct({ fileId: uuidOrStringSchema });

/**
 * A member's editor joined to a file's live document: the frames the
 * document sends the editor, in the order it sends them, which end once it
 * lets the editor go; and where each frame the editor sends goes.
 */
const joinedEditorSchema = Schema.Struct({
	toEditor: Schema.declare((input): input is Stream.Stream<Uint8Array> => Stream.isStream(input), {
		title: "LiveDocumentFrames",
	}),
	fromEditor: Schema.declare(
		(input): input is (frame: Uint8Array) => void => typeof input === "function",
		{ title: "LiveDocumentReceiver" },
	),
});

/**
 * A file made from one members edit live, for a member to save: its name,
 * the file's title with its format's extension, its media type and its bytes.
 */
const downloadSchema = Schema.Struct({
	name: Schema.String,
	contentType: Schema.String,
	stream: fileBytesSchema,
});

/** Downloading requires access to the file and a complete reading of its live content or last version. */
const liveFileDownloadErrors = [
	FileExportBusy,
	SlidePictureExportFailed,
	ResourceHidden,
	BotCannotReach,
	LiveDocumentUnreadable,
	DeckHtmlUnreadable,
] as const;

/** Held back: bytes for a member's browser, where a bot reads the file's text instead. */
const readByBotsAsText = <const What extends string>(what: What) =>
	({
		kind: "heldBack",
		reason: `It is ${what}, for a member's browser; a bot reads a file's text with file_read.`,
	}) as const;

export const ARTBOARD_RULES = `When the board uses a design system, read its pinned version with file_read, follow its guidelines, and use the tokens provided on every artboard via var(--color-…), var(--font-…), var(--space-…) and var(--radius-…). Write each artboard as one complete, self-contained HTML document. Treat its width and height as the browser window. For fixed designs (390×844 phone screens, posters, social posts, print), size the root exactly to the artboard. For websites, dashboards and app pages, use a fluid layout at the chosen width (1280–1440px for desktop) and set the height to the page height at that width. Omit x and y to place a new artboard beside the others.
Nothing external is fetched. Use system font stacks, CSS and inline SVG. Label placeholders for real photos and logos. Use [PLACEHOLDER] for unknown facts, prices and statistics.
Use the preloaded Alpine.js CSP build for interactions: x-data, x-for, x-if, x-show, x-text, :attr/x-bind, @event/x-on and x-model. Register components with <script>document.addEventListener('alpine:init', () => { Alpine.data('name', () => ({ ... })) })</script>. In attribute expressions use only property access, method calls, comparisons, ternaries, a = b, n++ and string +. Move logic that needs arrows, template literals, += or globals such as Math or window into component methods.
Declare tweakable design properties (colors, spacing, counts) once: <script type="application/json" data-artboard-props>{"accent":{"type":"color","label":"Accent","default":"#2563eb"}}</script>. Use color, number with min/max/step, text, boolean or choice with options. Members tune declared properties with sliders and other controls, so declare the design's key levers such as accent color, spacing scale, corner radius and column count. Keep copy in the HTML. Read properties with $store.props.accent in markup or Alpine.store('props').accent in methods.
Use real buttons, links and labeled inputs, text contrast of at least 4.5:1 and inline stroke SVG icons. Avoid emoji.
Link artboards with href="#artboard=<id>" when the target exists (use its id from file_read or a write result), or its URL-encoded name otherwise, to make clickable prototypes.
For changes, read the HTML with artboard_read or use the revision from your last write. Pass that revision as baseRevision. Prefer artboard_edit for small changes. If a member changed the artboard, a stale change is refused: read again and redo the change.`;

type ArtboardWriteTarget =
	| { name: string; artboardId?: never; baseRevision?: never }
	| { artboardId: string; baseRevision: string };

const artboardId = artboardSchema.fields.id;
const baseRevision = artboardSchema.fields.revision;
const artboardChanges = {
	name: Schema.optionalKey(artboardSchema.fields.name),
	x: Schema.optionalKey(Schema.Int),
	y: Schema.optionalKey(Schema.Int),
	width: Schema.optionalKey(artboardSchema.fields.width),
	height: Schema.optionalKey(artboardSchema.fields.height),
};
const boardWrite = {
	output: fileWriteOutcomeSchema,
	changes: true,
	http: modelOnly,
	errors: [
		...readErrors,
		ActionForbidden,
		TurnEnded,
		TurnExecutionSuperseded,
		FileStale,
		BoardChangeRefused,
		FileContentTooLarge,
	],
} as const;
const designSystemId = Schema.NullOr(uuidSchema);
const memberArtboardChange = {
	changes: true,
	botLoop: { kind: "heldBack", reason: "Members edit artboards by hand here." },
	errors: [ResourceHidden, BotCannotReach, ActionForbidden, FileStale, FileTooLarge],
} as const;
export const filesContracts = {
	"boards.useDesignSystem": OperationContract.make("boards.useDesignSystem", {
		...memberArtboardChange,
		description:
			"Pin the current version of a project design system on the live board, or clear it.",
		input: Schema.Struct({ fileId, designSystemId }),
		output: Schema.Void,
		errors: [ResourceHidden, BotCannotReach, ActionForbidden, FileTooLarge, BoardChangeRefused],
		http: { kind: "offered", method: "POST", path: "/files/:fileId/design-system" },
	}),
	"boards.editArtboard": OperationContract.make("boards.editArtboard", {
		...memberArtboardChange,
		description: "Apply a hand edit to an artboard at its current revision.",
		input: Schema.Struct({ fileId, artboardId, baseRevision, patch: artboardPatchSchema }),
		output: Schema.Struct({
			revision: baseRevision,
			nodeId: Schema.optionalKey(Schema.Int),
			undo: Schema.Struct({ artboardId, before: baseRevision, after: baseRevision }),
		}),
		errors: [...memberArtboardChange.errors, ArtboardPatchRefused, FileContentTooLarge],
		http: { kind: "offered", method: "POST", path: "/files/:fileId/artboards/:artboardId/edits" },
	}),
	"boards.restoreArtboardRevision": OperationContract.make("boards.restoreArtboardRevision", {
		...memberArtboardChange,
		description: "Restore a kept revision while the artboard still shows the expected revision.",
		input: Schema.Struct({ fileId, artboardId, from: baseRevision, to: baseRevision }),
		output: Schema.Void,
		http: {
			kind: "offered",
			method: "POST",
			path: "/files/:fileId/artboards/:artboardId/revision",
		},
	}),
	"boards.create": OperationContract.make("boards.create", {
		...boardWrite,
		botLoop: { ...inTurn, tool: "board_create", personalBotAsks: true },
		description:
			"Create an empty board in this chat's project. If the project has a design system, pass its designSystemId unless asked otherwise. Use its fileId with artboard_write to add self-contained HTML artboards.",
		input: Schema.Struct({
			title: fileTitleSchema,
			designSystemId: Schema.optionalKey(designSystemId),
		}),
		errors: [...boardWrite.errors, DeckHtmlRefused],
	}),
	"boards.write": OperationContract.make("boards.write", {
		...boardWrite,
		errors: [...boardWrite.errors, FileTooLarge],
		botLoop: { ...inTurn, tool: "artboard_write", personalBotAsks: true },
		description: `Add a named artboard or replace one by artboardId and baseRevision. ${ARTBOARD_RULES}`,
		input: Schema.Struct({
			fileId,
			html: fileContentSchema,
			...artboardChanges,
			artboardId: Schema.optionalKey(artboardId),
			baseRevision: Schema.optionalKey(baseRevision),
		}).pipe(
			Schema.refine(
				(input): input is typeof input & ArtboardWriteTarget =>
					input.artboardId === undefined
						? input.name !== undefined && input.baseRevision === undefined
						: input.baseRevision !== undefined,
				{
					message: "Give a name to add an artboard, or artboardId and baseRevision to replace one.",
				},
			),
		),
	}),
	"boards.edit": OperationContract.make("boards.edit", {
		...boardWrite,
		botLoop: { ...inTurn, tool: "artboard_edit", personalBotAsks: true },
		description:
			"Replace one unique, exact passage in the HTML from artboard_read. Pass its revision as baseRevision and follow the format in artboard_write. If stale, read again and redo the edit.",
		input: Schema.Struct({
			fileId,
			artboardId,
			baseRevision,
			oldText: fileContentSchema.check(Schema.isMinLength(1)),
			newText: fileContentSchema,
		}),
		errors: [...boardWrite.errors, FileTooLarge, FileEditTextUnmatched],
	}),
	"boards.arrange": OperationContract.make("boards.arrange", {
		...boardWrite,
		errors: [...boardWrite.errors, FileTooLarge],
		botLoop: { ...inTurn, tool: "board_arrange", personalBotAsks: true },
		description:
			"Change artboard names, places and sizes, remove artboards, set their order back to front, and add, edit or remove sticky notes. Read notes as feedback from members, and leave a note to explain choices when useful.",
		input: Schema.Struct({
			fileId,
			baseVersion,
			designSystemId: Schema.optionalKey(designSystemId),
			addNotes: Schema.optionalKey(
				Schema.Array(stickyNoteSchema).check(Schema.isMaxLength(MAX_STICKY_NOTES)),
			),
			editNotes: Schema.optionalKey(
				Schema.Array(
					Schema.Struct({
						x: Schema.optionalKey(stickyNoteSchema.fields.x),
						y: Schema.optionalKey(stickyNoteSchema.fields.y),
						width: Schema.optionalKey(stickyNoteSchema.fields.width),
						text: Schema.optionalKey(stickyNoteSchema.fields.text),
						color: Schema.optionalKey(stickyNoteSchema.fields.color),
						artboardId: stickyNoteSchema.fields.artboardId,
						id: uuidSchema,
					}),
				).check(Schema.isMaxLength(MAX_STICKY_NOTES)),
			),
			removeNotes: Schema.optionalKey(
				Schema.Array(uuidSchema).check(Schema.isMaxLength(MAX_STICKY_NOTES)),
			),
			changes: Schema.optionalKey(
				Schema.Array(Schema.Struct({ artboardId, ...artboardChanges })).check(
					Schema.isMaxLength(MAX_ARTBOARDS),
				),
			),
			remove: Schema.optionalKey(Schema.Array(artboardId).check(Schema.isMaxLength(MAX_ARTBOARDS))),
			order: Schema.optionalKey(Schema.Array(artboardId).check(Schema.isMaxLength(MAX_ARTBOARDS))),
		}),
	}),
	"boards.read": OperationContract.make("boards.read", {
		description: "Read one artboard and its HTML at the current or a given file version.",
		input: Schema.Struct({ fileId, artboardId, version: Schema.optionalKey(baseVersion) }),
		output: Schema.Struct({
			...artboardSchema.fields,
			notes: Schema.Array(stickyNoteSchema),
			html: Schema.String,
		}),
		changes: false,
		http: modelOnly,
		botLoop: { ...inTurn, tool: "artboard_read", personalBotAsks: false },
		errors: [...readErrors, BoardChangeRefused],
	}),
	"files.create": OperationContract.make("files.create", {
		description: "Create a document or slide deck from the project's Files page.",
		input: Schema.Struct({
			projectId: uuidSchema,
			kind: Schema.Literals(RICH_TEXT_FILE_KINDS),
		}),
		output: Schema.Struct({ fileId: uuidSchema }),
		errors: [ResourceHidden, BotCannotReach, ActionForbidden],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/files", status: 201 },
		botLoop: { kind: "heldBack", reason: "Members create files here. Bots use file_write." },
	}),
	"files.rename": OperationContract.make("files.rename", {
		description: "Set a file's title independently of its content.",
		input: Schema.Struct({
			fileId: uuidSchema,
			title: fileTitleSchema.check(Schema.isPattern(/^[^\p{Cc}]*$/u)),
		}),
		output: Schema.Void,
		errors: [ResourceHidden, BotCannotReach, ActionForbidden],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/files/:fileId/title" },
		botLoop: { kind: "heldBack", reason: "Bots can supply a title with file_write." },
	}),
	"files.servePage": OperationContract.make("files.servePage", {
		description: "Serve the version of an HTML page that its content-origin address opens.",
		input: Schema.Struct({ fileId }),
		output: Schema.Struct({ title: Schema.String, html: Schema.String }),
		errors: [ResourceHidden],
		changes: false,
		http: contentOriginOnly,
		botLoop: contentOriginOnly,
	}),
	"files.listWritten": OperationContract.make("files.listWritten", {
		description:
			"List the documents, slide decks, boards, design systems and pages written in the project this chat works in, newest first.",
		input: Schema.Record(Schema.String, Schema.Never),
		output: Schema.Struct({ files: Schema.Array(fileListing) }),
		errors: readErrors,
		changes: false,
		http: modelOnly,
		botLoop: { ...inTurn, tool: FILE_LIST_TOOL, personalBotAsks: false },
	}),
	"files.readWritten": OperationContract.make("files.readWritten", {
		description:
			"Read the current content and version of a document, slide deck or page from file_list, or a design system or board as JSON. Each entry in artboards gives id (artboardId), name, x, y, width, height and revision (baseRevision for HTML changes). Use artboard_read for its HTML. Pass version to read a numbered copy. For a long result, use read_chat_file on the returned file to search or page through the source. Use the original fileId for edits. updatedAt is the file's last update time and does not identify who saved a version or when. A file on a message is read with read_chat_file.",
		input: Schema.Struct({ fileId, version: Schema.optionalKey(baseVersion) }),
		output: Schema.Struct({
			status: Schema.Literal("found"),
			...fileListing.fields,
			content: Schema.String,
			revision: Schema.String,
		}),
		errors: [...readErrors, LiveDocumentUnreadable],
		changes: false,
		http: modelOnly,
		botLoop: { ...inTurn, tool: FILE_READ_TOOL, personalBotAsks: false },
	}),
	"files.write": OperationContract.make("files.write", {
		description: `Write a file for work members will come back to, such as a plan, report, notes, slide deck or page. To create one, provide \`kind\` and \`title\`. To replace the content of an existing file as a new version, provide its \`fileId\` and \`baseVersion\`, plus baseRevision from file_read. Supply a new title to rename it. A title change answering an edit request is refused because members can only accept content suggestions. If the file cannot be read whole, tell the member and leave it as it is. Use file_edit for a small change. ${KIND_RULES}`,
		input: Schema.Struct({
			fileId: Schema.optionalKey(Schema.Union([fileId, Schema.Literal("")])),
			baseVersion: Schema.optionalKey(baseVersion),
			baseRevision: Schema.optionalKey(
				Schema.String.annotate({
					description: "The revision returned by file_read, required when replacing a file.",
				}),
			),
			kind: Schema.optionalKey(
				Schema.Literals(["markdown", "slides", "html", "design-system"]).annotate({
					description: "Needed when creating. A file's kind stays fixed.",
				}),
			),
			title: Schema.optionalKey(fileTitleSchema),
			content: fileContentSchema,
		}),
		output: fileWriteOutcomeSchema,
		errors: [...writeErrors, FileKindFixed, InvalidFileWrite],
		changes: true,
		http: modelOnly,
		botLoop: { ...inTurn, tool: FILE_WRITE_TOOL, personalBotAsks: true },
	}),
	"files.edit": OperationContract.make("files.edit", {
		description:
			'Change part of a file by replacing oldText with newText. Read the current source with file_read and quote a unique, exact passage as oldText, including HTML entities such as &nbsp; in a slide deck. To embed a posted picture, pass newText as a JSON array. Each imageAttachment object inserts the whole image. Decks also accept posted static SVGs with self-contained artwork. For a document use ["the original paragraph\\n\\n", {"imageAttachment":"attached file ID","alt":"picture description"}]. To replace the contents of a slide image box use ["<p>", {"imageAttachment":"attached file ID","alt":"picture description"}, "</p>"]. Put any surrounding slide HTML in the string parts. For a long read, find the passage with read_chat_file. If the file reports unreadable content, tell the member and leave it as it is.',
		input: Schema.Struct({
			fileId,
			baseVersion,
			oldText: Schema.String.check(
				Schema.isMinLength(1),
				Schema.isMaxLength(MAX_FILE_CONTENT_CHARACTERS),
			),
			newText: Schema.Union([
				fileContentSchema,
				Schema.Array(Schema.Union([fileContentSchema, editImageAttachmentSchema])).check(
					Schema.isMaxLength(2 * MAX_ATTACHMENTS_PER_MESSAGE + 1),
					Schema.makeFilter(
						(parts) =>
							parts.reduce(
								(length, part) =>
									length + (typeof part === "string" ? part.length : part.alt.length),
								0,
							) <= MAX_FILE_CONTENT_CHARACTERS,
						{ message: "Replacement text exceeds the file size limit" },
					),
				),
			]),
		}),
		output: fileWriteOutcomeSchema,
		errors: [
			...writeErrors,
			InvalidFileWrite,
			FileEditTextUnmatched,
			ChatFileNotFound,
			FileImageNotOfType,
			FileImagesFull,
		],
		changes: true,
		http: modelOnly,
		botLoop: { ...inTurn, tool: FILE_EDIT_TOOL, personalBotAsks: true },
	}),
	"files.startEditChat": OperationContract.make("files.startEditChat", {
		description: "Start the chat for a project file's first edit request with attachments.",
		input: Schema.Struct({
			fileId,
			retryKey: uuidSchema,
			instruction: newMessageSchema.fields.message.check(Schema.isMinLength(1)),
		}),
		output: Schema.Struct({ chatId: uuidSchema }),
		errors: [ResourceHidden, BotCannotReach, ActionForbidden],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/files/:fileId/edit-chats", status: 201 },
		botLoop: { kind: "heldBack", reason: "Members start file chats from their editor." },
	}),
	"files.requestEdit": OperationContract.make("files.requestEdit", {
		description: "Post a request for one bot to suggest an edit to this file.",
		input: Schema.Struct({
			fileId,
			/** For a file without an originating chat, null starts a project chat with this request. */
			chatId: Schema.NullOr(uuidSchema),
			botId: uuidSchema,
			instruction: newMessageSchema.fields.message.check(Schema.isMinLength(1)),
			attachments: newMessageSchema.fields.attachments,
			retryKey: uuidSchema,
			message: newMessageSchema.fields.message.check(Schema.isMinLength(1)),
		}),
		output: messageSchema,
		errors: [
			DeckHtmlUnreadable,
			ResourceHidden,
			BotCannotReach,
			ActionForbidden,
			BotHasNoModel,
			MessageRetryKeyConflict,
			UnsentAttachmentsNotFound,
		],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/files/:fileId/edit-requests", status: 201 },
		botLoop: { kind: "heldBack", reason: "Members ask for edits from their editor." },
	}),
	"files.editLive": OperationContract.makeLongRunning("files.editLive", {
		description:
			"Join a file from your editor to see live changes. Members with edit access can also write. A change to your access ends the live session.",
		input: Schema.Struct({
			fileId: uuidOrStringSchema,
			/**
			 * What the editor says it was built for, as the address it opened
			 * says; none when it says nothing this version reads, as an editor
			 * built for a kind of file this version doesn't have would.
			 */
			builtFor: Schema.optional(liveEditorQuerySchema),
		}),
		output: joinedEditorSchema,
		errors: [ResourceHidden, ActionForbidden, LiveEditorRefused, DeckHtmlUnreadable, FileTooLarge],
		http: {
			kind: "heldBack",
			reason:
				"The live document's WebSocket opens it, and passes the document's frames between it and the member's editor.",
		},
		botLoop: {
			kind: "heldBack",
			reason: "A bot changes a live document with its file tools, not from an editor.",
		},
	}),
	"files.keepImage": OperationContract.make("files.keepImage", {
		description:
			"Keep an image in a file members edit live, to show in it, answering the address the file refers to it by. The same image kept again is kept once.",
		input: Schema.Struct({
			...aLiveFile.fields,
			type: fileImageTypeSchema,
			content: uploadedBytesSchema,
		}),
		output: Schema.Struct({ address: Schema.String }),
		errors: [
			ResourceHidden,
			BotCannotReach,
			ActionForbidden,
			FileTooLarge,
			UploadInterrupted,
			FileImageNotOfType,
			FileImagesFull,
		],
		changes: true,
		http: {
			kind: "ownEndpoint",
			reason: "The image's bytes are the body, read whole to be checked and named by their digest.",
		},
		botLoop: {
			kind: "heldBack",
			reason:
				"A member keeps an image from their editor; a bot writes a file's text with its file tools.",
		},
	}),
	"files.image": OperationContract.make("files.image", {
		description: "An image a file members edit live keeps, with its own media type.",
		input: Schema.Struct({ ...aLiveFile.fields, imageId: Schema.String }),
		output: Schema.Struct({
			contentType: Schema.String,
			/** In bytes. */
			size: Schema.Number,
			stream: fileBytesSchema,
		}),
		errors: [ResourceHidden, BotCannotReach, FileImageNotFound],
		changes: false,
		http: {
			kind: "ownEndpoint",
			reason: "It answers with the image's bytes, under the image's own media type.",
		},
		botLoop: readByBotsAsText("an image's bytes"),
	}),
	"files.downloadWord": OperationContract.make("files.downloadWord", {
		description:
			"A markdown file as a Word file named after its title, holding what members see in it now and the images it keeps.",
		input: aLiveFile,
		output: downloadSchema,
		errors: [
			ResourceHidden,
			BotCannotReach,
			LiveDocumentUnreadable,
			WordExportFailed,
			FileExportBusy,
		],
		changes: false,
		http: {
			kind: "ownEndpoint",
			reason: "It answers with the Word file's bytes, as a download named after the file's title.",
		},
		botLoop: readByBotsAsText("a Word file's bytes"),
	}),
	"files.downloadPowerPoint": OperationContract.make("files.downloadPowerPoint", {
		description:
			"A slide deck as a PowerPoint file named after its title, holding what members see in it now and the images it keeps.",
		input: aLiveFile,
		output: downloadSchema,
		errors: [...liveFileDownloadErrors, PowerPointTablesTooLarge],
		changes: false,
		http: {
			kind: "ownEndpoint",
			reason:
				"It answers with the PowerPoint file's bytes, as a download named after the file's title.",
		},
		botLoop: readByBotsAsText("a PowerPoint file's bytes"),
	}),
	"files.downloadPdf": OperationContract.make("files.downloadPdf", {
		description:
			"A document or slide deck as a PDF named after its title, with its current content and images, excluding pending suggestions. Each slide gets one page, except those skipped when presenting; a deck whose every slide is skipped has no PDF.",
		input: aLiveFile,
		output: downloadSchema,
		errors: [...liveFileDownloadErrors, EverySlideSkipped],
		changes: false,
		http: {
			kind: "ownEndpoint",
			reason: "It answers with the PDF's bytes, as a download named after the file's title.",
		},
		botLoop: readByBotsAsText("a PDF's bytes"),
	}),
	"files.downloadBoard": OperationContract.make("files.downloadBoard", {
		description: "A board as a ZIP of standalone HTML artboards at its live or numbered version.",
		input: Schema.Struct({ ...aLiveFile.fields, version: Schema.optionalKey(baseVersion) }),
		output: downloadSchema,
		errors: [ResourceHidden, BotCannotReach, FileExportBusy],
		changes: false,
		http: {
			kind: "ownEndpoint",
			reason: "It answers with ZIP bytes, as a download named after the board's title.",
		},
		botLoop: readByBotsAsText("a board ZIP's bytes"),
	}),
} as const;
