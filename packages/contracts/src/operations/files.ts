import { Schema, Stream } from "effect";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "../attachments.ts";
import { ChatFileNotFound } from "../errors/chat-reads.ts";
import {
	BotHasNoModel,
	FileTooLarge,
	MessageNotFinished,
	MessageRetryKeyConflict,
	UnsentAttachmentsNotFound,
	UploadInterrupted,
} from "../errors/chats.ts";
import {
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
	PageImagesRefused,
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
import { pageTokenSchema } from "../file-pages.ts";
import {
	FILE_EDIT_TOOL,
	FILE_LIST_TOOL,
	FILE_READ_TOOL,
	FILE_WRITE_TOOL,
	fileContentSchema,
	fileImageTypeSchema,
	fileTitleSchema,
	fileWriteOutcomeSchema,
	LIVE_FILE_KINDS,
	liveEditorQuerySchema,
	MAX_FILE_CONTENT_CHARACTERS,
	writtenFileKindSchema,
	writtenFileSchema,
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
	kind: Schema.Union([writtenFileKindSchema, Schema.Literal("upload")]),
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
const KIND_RULES = `A \`markdown\` file is markdown with \`#\` headings. ${SLIDES_RULES} An \`html\` page is a complete HTML document, shown in the chat under your reply as well as on its own, so it suits charts, tables and small interactive tools. It can't embed posted pictures, so use a document or deck for work that needs them. Make it responsive: it is shown in the chat, opened large beside it and on phones, from about 360px to 1200px wide, so use fluid widths with no fixed or maximum width of its own, let rows wrap or stack when narrow, and size charts and canvases to their container, redrawing when it resizes. It is drawn on the chat's own ground with the app's theme, so it looks part of the chat: leave the page background transparent, add no outer card or border of your own, and color it with the app's CSS variables, which follow light and dark mode: --foreground, --body-foreground, --muted-foreground, --subtle-foreground for text; --card, --panel, --chip, --hover for surfaces; --border, --border-strong; --primary, --link, --success-text, --destructive-text, --warning for accents; and --font-sans, --font-mono. It runs in an isolated frame with no network access except scripts from https://cdn.jsdelivr.net (such as Chart.js), so inline its CSS and embed its data.`;

const readErrors = [ResourceHidden, BotCannotReach, ApprovalNeeded, ApprovalRefused] as const;
const writeErrors = [
	...readErrors,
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
/** Turn rules may require approval even when the operation itself doesn't. */
const inTurn = { kind: "offered", offeredIn: "everywhere", approval: { kind: "never" } } as const;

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

const memberFileTitle = fileTitleSchema.check(Schema.isPattern(/^[^\p{Cc}]*$/u));

export const filesContracts = {
	"files.create": OperationContract.make("files.create", {
		description:
			"Create a document or slide deck, or save an original upload in the project's Files.",
		input: Schema.Struct({
			projectId: uuidSchema,
			kind: Schema.Literals([...LIVE_FILE_KINDS, "upload"]),
			uploadId: Schema.optionalKey(uuidSchema),
			/** A folder upload can show its relative path while keeping the original download name. */
			title: Schema.optionalKey(memberFileTitle),
		}).check(
			Schema.makeFilter(
				({ kind, uploadId, title }) =>
					kind === "upload" ? uploadId !== undefined : title === undefined,
				{ message: "Only an original upload can supply a title, and it requires an upload ID" },
			),
		),
		output: Schema.Struct({ fileId: uuidSchema }),
		errors: [ResourceHidden, BotCannotReach, ActionForbidden],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/files", status: 201 },
		botLoop: { kind: "heldBack", reason: "Members create files here. Bots use file_write." },
	}),
	"files.importUpload": OperationContract.make("files.importUpload", {
		description: "Save an upload's editable content as its second version.",
		input: Schema.Struct({ fileId: uuidSchema, content: fileContentSchema }),
		output: Schema.Void,
		errors: [
			ResourceHidden,
			BotCannotReach,
			ActionForbidden,
			FileStale,
			MessageNotFinished,
			FileContentTooLarge,
			DeckHtmlRefused,
		],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/files/:fileId/import" },
		botLoop: { kind: "heldBack", reason: "Members import uploads in Files." },
	}),
	"files.original": OperationContract.make("files.original", {
		description: "Download the original upload with its original formatting.",
		input: aLiveFile,
		output: downloadSchema,
		errors: [ResourceHidden, BotCannotReach],
		changes: false,
		http: { kind: "ownEndpoint", reason: "Streams the original bytes." },
		botLoop: readByBotsAsText("an original upload"),
	}),
	"files.rename": OperationContract.make("files.rename", {
		description: "Set a file's title independently of its content.",
		input: Schema.Struct({
			fileId: uuidSchema,
			title: memberFileTitle,
		}),
		output: Schema.Void,
		errors: [ResourceHidden, BotCannotReach, ActionForbidden],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/files/:fileId/title" },
		botLoop: { kind: "heldBack", reason: "Bots can supply a title with file_write." },
	}),
	"files.servePage": OperationContract.make("files.servePage", {
		description: "Open an unexpired page address as the signed-in viewer.",
		input: Schema.Struct({ token: pageTokenSchema }),
		output: Schema.Struct({
			url: Schema.String,
			title: Schema.String,
			html: Schema.String,
			outsideRun: writtenFileSchema.fields.outsideRun,
		}),
		errors: [ResourceHidden],
		changes: false,
		http: { kind: "offered", method: "POST", path: "/pages/open" },
		botLoop: readByBotsAsText("an HTML page"),
	}),
	"files.listWritten": OperationContract.make("files.listWritten", {
		description:
			"List files in this chat's project, newest first. For kind upload, pass the fileId as file to read_chat_file and omit chat. Use file_read for documents, slide decks and pages.",
		input: Schema.Record(Schema.String, Schema.Never),
		output: Schema.Struct({ files: Schema.Array(fileListing) }),
		errors: readErrors,
		changes: false,
		http: modelOnly,
		botLoop: { ...inTurn, tool: FILE_LIST_TOOL, personalBotAsks: false },
	}),
	"files.readWritten": OperationContract.make("files.readWritten", {
		description:
			"Read the current content and version of a document, slide deck or page from file_list. For a long result, use read_chat_file on the returned file to search or page through the source. Use the original fileId for edits. updatedAt is the file's last update time and does not identify who saved a version or when. For uploads and message attachments, use read_chat_file.",
		input: Schema.Struct({ fileId }),
		output: Schema.Struct({
			status: Schema.Literal("found"),
			...fileListing.fields,
			kind: writtenFileKindSchema,
			link: Schema.optional(Schema.String),
			content: Schema.String,
			revision: Schema.String,
		}),
		errors: [...readErrors, LiveDocumentUnreadable],
		changes: false,
		http: { kind: "offered", method: "GET", path: "/files/:fileId/source" },
		botLoop: {
			...inTurn,
			tool: FILE_READ_TOOL,
			approval: { kind: "byProjectAccess" },
			personalBotAsks: false,
		},
	}),
	"files.write": OperationContract.make("files.write", {
		description: `Save reports, plans, notes, slide decks and pages directly in Files. To create one, provide \`kind\` and \`title\`. To replace the content of an existing file as a new version, provide its \`fileId\` and \`baseVersion\`, plus baseRevision from file_read. Supply a new title to rename it. A title change answering an edit request is refused because members can only accept content suggestions. If the file cannot be read whole, tell the member and leave it as it is. Use file_edit for a small change. ${KIND_RULES}`,
		input: Schema.Struct({
			fileId: Schema.optionalKey(Schema.Union([fileId, Schema.Literal("")])),
			baseVersion: Schema.optionalKey(baseVersion),
			baseRevision: Schema.optionalKey(
				Schema.String.annotate({
					description: "The revision returned by file_read, required when replacing a file.",
				}),
			),
			kind: Schema.optionalKey(
				writtenFileKindSchema.annotate({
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
		botLoop: {
			...inTurn,
			tool: FILE_WRITE_TOOL,
			approval: { kind: "byProjectAccess" },
			personalBotAsks: true,
		},
	}),
	"files.edit": OperationContract.make("files.edit", {
		description:
			'Change part of a file by replacing oldText with newText. Read the current source with file_read and quote a unique, exact passage as oldText, including HTML entities such as &nbsp; in a slide deck. To embed a posted picture, pass newText as a JSON array. Each imageAttachment object inserts the whole image. Decks also accept posted static SVGs with self-contained artwork. HTML pages can\'t embed posted pictures, only documents and decks can. For a document use ["the original paragraph\\n\\n", {"imageAttachment":"attached file ID","alt":"picture description"}]. To replace the contents of a slide image box use ["<p>", {"imageAttachment":"attached file ID","alt":"picture description"}, "</p>"]. Put any surrounding slide HTML in the string parts. For a long read, find the passage with read_chat_file. If the file reports unreadable content, tell the member and leave it as it is.',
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
			FileEditTextUnmatched,
			ChatFileNotFound,
			FileImageNotOfType,
			FileImagesFull,
			PageImagesRefused,
		],
		changes: true,
		http: modelOnly,
		botLoop: {
			...inTurn,
			tool: FILE_EDIT_TOOL,
			approval: { kind: "byProjectAccess" },
			personalBotAsks: true,
		},
	}),
	"files.requestEdit": OperationContract.make("files.requestEdit", {
		description: "Post a request for one bot to suggest an edit to this file.",
		input: Schema.Struct({
			fileId,
			/** For a file without an originating chat, null starts a project chat with this request. */
			chatId: Schema.NullOr(uuidSchema),
			botId: uuidSchema,
			instruction: newMessageSchema.fields.message.check(Schema.isMinLength(1)),
			timeZone: newMessageSchema.fields.timeZone,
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
} as const;
