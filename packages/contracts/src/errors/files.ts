import { DisplayName, type DomainError, type UserText, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";
import { type FileImageType, SVG_TYPE, writtenFileKindSchema } from "../files.ts";
import { sizeForMembers } from "./chats.ts";

export class FileStale
	extends Schema.TaggedError<FileStale>()("FileStale", {
		currentVersion: Schema.Int,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`The file is at version ${this.currentVersion} now. Read it again and base your change on that.`;
	}
}

export class FileExportBusy
	extends Schema.TaggedError<FileExportBusy>()("FileExportBusy", {})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`Other files are being exported. Try exporting again shortly.`;
	}
}

export class SlidePictureExportFailed
	extends Schema.TaggedError<SlidePictureExportFailed>()("SlidePictureExportFailed", {
		slideNumber: Schema.Int,
		description: DisplayName.schema,
	})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return this.description
			? userText`The export couldn't draw “${this.description}” on slide ${this.slideNumber}. Try again or replace the picture with a PNG.`
			: userText`The export couldn't draw a picture on slide ${this.slideNumber}. Try again or replace the picture with a PNG.`;
	}
}

export class WordExportFailed
	extends Schema.TaggedError<WordExportFailed>()("WordExportFailed", { cause: Schema.Defect() })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`This file couldn't be converted to Word. You can still open and edit it in Sugabots.`;
	}
}

/**
 * The table that takes a deck over its PowerPoint export budget. Both the
 * slide number and the table's number on that slide start at one.
 */
export class PowerPointTablesTooLarge
	extends Schema.TaggedError<PowerPointTablesTooLarge>()("PowerPointTablesTooLarge", {
		slide: Schema.Int,
		table: Schema.Int,
		rows: Schema.Int,
		columns: Schema.Int,
		maxCells: Schema.Int,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `Table ${this.table} on slide ${this.slide} (${this.rows} × ${this.columns}) exceeds the deck's ${this.maxCells}-cell PowerPoint budget`;
	}
	get userMessage() {
		const rows = this.rows === 1 ? "row" : "rows";
		const columns = this.columns === 1 ? "column" : "columns";
		return userText`Table ${this.table} on slide ${this.slide} (${this.rows} ${rows} by ${this.columns} ${columns}) takes this deck over the PowerPoint export limit of ${this.maxCells} table cells. Make merged cells narrower, remove rows or columns, or move a table to another deck.`;
	}
}

/** A deck's PDF was asked for while every slide is skipped, which would leave it no page. */
export class EverySlideSkipped
	extends Schema.TaggedError<EverySlideSkipped>()("EverySlideSkipped", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`Every slide in this deck is skipped, so its PDF would have no pages. To include a slide, open its menu and choose Unskip slide.`;
	}
}

export class FileKindFixed
	extends Schema.TaggedError<FileKindFixed>()("FileKindFixed", {
		kind: writtenFileKindSchema,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`The file's kind is ${this.kind}. Leave out fileId to create a file of another kind.`;
	}
}

export class BoardChangeRefused
	extends Schema.TaggedError<BoardChangeRefused>()("BoardChangeRefused", {
		reason: Schema.Literals([
			"Change a board through its artboards.",
			"This file is not a board.",
			"The board has no such artboard.",
			"The board is full.",
			"There is no room beside the artboards. Give the new artboard an x position.",
			"Name each remaining artboard once in the order.",
			"Choose a design system in this project.",
			"Change or remove each artboard only once.",
			"Change or remove each sticky note only once.",
			"The sticky note id is already in use.",
			"The board is full of sticky notes.",
			"The board has no such sticky note.",
		]),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`${this.reason}`;
	}
}

export class FileContentTooLarge
	extends Schema.TaggedError<FileContentTooLarge>()("FileContentTooLarge", {
		maxCharacters: Schema.Int,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`The file would exceed ${this.maxCharacters} characters. Shorten it or split it into more than one file.`;
	}
}

export class FileEditTextUnmatched
	extends Schema.TaggedError<FileEditTextUnmatched>()("EditTextUnmatched", {
		matches: Schema.Int,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return this.matches === 0
			? userText`oldText isn't in the file. Read it again and quote its text exactly.`
			: userText`oldText appears ${this.matches} times. Quote more around the change so it appears once.`;
	}
}

export class InvalidFileWrite
	extends Schema.TaggedError<InvalidFileWrite>()("InvalidFileWrite", {
		missing: Schema.Literals(["kindAndTitle", "baseVersion", "baseRevision", "validDesignSystem"]),
		section: Schema.optionalKey(
			Schema.Literals(["colors", "fonts", "fontSizes", "spacing", "radii"]),
		),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		if (this.section)
			return userText`Check tokens.${this.section} in the design system. Its names, values and size must follow the format in file_write.`;
		if (this.missing === "validDesignSystem")
			return userText`Use design-system JSON with markdown guidelines and named colors, fonts, spacing and radii in tokens. Check token names and CSS values against the format in file_write.`;
		return this.missing === "kindAndTitle"
			? userText`A new file needs a kind and a title.`
			: this.missing === "baseRevision"
				? userText`Replacing a file needs the revision from file_read. Read the file and pass its revision as baseRevision.`
				: userText`Changing a file needs the baseVersion you read or last wrote. Use file_read to find it.`;
	}
}

/**
 * Why a deck's HTML can't be read: it holds elements nested deeper than any
 * slide's (`MOST_NESTED_ELEMENTS` in `deck-html.ts`), as HTML written to break
 * a reader does (`nestedTooDeeply`), or some of its words would be lost, as
 * the deck's schema finds no place for them (`wordsLost`).
 */
const deckUnreadableSchema = Schema.Literals(["nestedTooDeeply", "wordsLost"]);

export type DeckUnreadable = typeof deckUnreadableSchema.Type;

/**
 * A bot's change overlaps a pending suggestion or cannot be represented safely as a suggestion.
 */
export class SuggestionBlocked
	extends Schema.TaggedError<SuggestionBlocked>()("SuggestionBlocked", {
		reason: Schema.optional(
			Schema.Literals(["pendingMove", "pendingSuggestion", "slideOrder", "title"]),
		),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		if (this.reason === "slideOrder")
			return userText`Adding and removing whole slides could discard edits when the suggestions are settled. Ask the member to switch to Editing to move or replace the slides.`;
		if (this.reason === "title")
			return userText`A file title can't be suggested. The title and content were left as they were. To suggest a content change, keep the current title.`;
		if (this.reason === "pendingMove")
			return userText`Moving these blocks could lose a pending suggestion. Settle the suggestion before moving them. Nothing was changed.`;
		if (this.reason === "pendingSuggestion")
			return userText`This edit overlaps a pending suggestion. Ask the member to accept or undo that suggestion before retrying the edit.`;
		return userText`This edit touches inline code or a code block that can't show the suggestion. Ask the member to edit that code directly.`;
	}
}

/**
 * A file that cannot be downloaded or changed without losing content.
 * A bot can still read the readable portion of a partly readable document: it holds
 * content this version of Sugabots can't read, as a newer version's block
 * would be (`partlyReadable`), or it is a deck's that holds what no deck can,
 * as a document's blocks (`notADeck`).
 */
export class LiveDocumentUnreadable
	extends Schema.TaggedError<LiveDocumentUnreadable>()("LiveDocumentUnreadable", {
		reason: Schema.Literals(["partlyReadable", "notADeck"]),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `A live document can't be read whole: ${this.reason}`;
	}
	get userMessage() {
		return userText`This version of Sugabots can't read the whole file. Downloading or changing it would leave out some content.`;
	}
}

/** Reasons to refuse a bot's deck write before changing any slide. */
const deckHtmlRefusalSchema = Schema.Union([
	Schema.Literals(["saysNothing", "imagePlacement"]),
	deckUnreadableSchema,
]);

/** What a bot is told for each reason its HTML for a deck was refused. */
const DECK_HTML_REFUSALS: Record<typeof deckHtmlRefusalSchema.Type, UserText> = {
	imagePlacement: userText`The slide couldn't embed that picture. Retry file_edit with newText as an array of three parts: the HTML up to and including <p>, the imageAttachment object, and the HTML starting with </p>. The object supplies the whole image. Nothing was changed.`,
	saysNothing: userText`That HTML holds no slide, nor anything a slide could, so nothing was changed. Write every slide the deck is to have, each a \`<section data-slide>\`; a deck always has at least one.`,
	nestedTooDeeply: userText`That HTML nests elements far deeper than any slide does, so it can't be read and nothing was changed. Write the slides again as sections, boxes and blocks.`,
	wordsLost: userText`Some words in that HTML stand where a slide has no place for them, so they would be lost, and nothing was changed. Put every word in a box's headings, paragraphs, lists, tables or quotes, or in a slide's speaker notes.`,
};

/** The HTML a bot wrote for a deck can't be the deck (see `deckHtmlRefusalSchema`), so nothing was changed. */
export class DeckHtmlRefused
	extends Schema.TaggedError<DeckHtmlRefused>()("DeckHtmlRefused", {
		reason: deckHtmlRefusalSchema,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `A bot's HTML for a deck was refused: ${this.reason}`;
	}
	get userMessage() {
		return DECK_HTML_REFUSALS[this.reason];
	}
}

/** A deck's HTML can't be read whole, so no deck is opened from it, rather than one that says less than it does. */
export class DeckHtmlUnreadable
	extends Schema.TaggedError<DeckHtmlUnreadable>()("DeckHtmlUnreadable", {
		reason: deckUnreadableSchema,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `A deck's HTML can't be read: ${this.reason}`;
	}
	get userMessage() {
		return this.reason === "nestedTooDeeply"
			? userText`This deck's HTML nests elements far deeper than any slide does, so it can't be read, and nothing in it was changed. A bot can write its slides again as sections, boxes and blocks.`
			: userText`Some words in this deck's HTML stand where a slide has no place for them, so reading it would lose them, and nothing in it was changed. A bot can write its slides again with every word in a box's headings, paragraphs, lists, tables or quotes, or in a slide's speaker notes.`;
	}
}

/** The file cannot keep the supplied bytes as an image of the named type. */
export class FileImageNotOfType
	extends Schema.TaggedError<FileImageNotOfType>()("FileImageNotOfType", {
		type: Schema.String,
		reason: Schema.Literals(["typeMismatch", "typeNotKept", "staticSvgRefused"]),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		if (this.reason === "typeMismatch")
			return `An image said to be ${this.type} holds bytes of another kind`;
		if (this.reason === "typeNotKept")
			return `This kind of file doesn't keep images of type ${this.type}`;
		return "The deck can't keep this SVG as static artwork";
	}
	get userMessage() {
		if (this.reason === "typeMismatch")
			return userText`This image says it's ${IMAGE_TYPE_NAMES.get(this.type) ?? "a supported image"}, but its content isn't one.`;
		if (this.reason === "typeNotKept")
			return userText`Choose a PNG, JPEG, GIF or WebP image to embed. Only decks can embed static SVG images.`;
		return userText`Decks can embed self-contained SVG shapes and text. For artwork that uses animation, HTML or embedded pictures, export it as PNG.`;
	}
}

/** What members call each kind of image a file keeps. */
const IMAGE_TYPE_NAMES = new Map(
	Object.entries({
		"image/png": "a PNG",
		"image/jpeg": "a JPEG",
		"image/gif": "a GIF",
		"image/webp": "a WebP",
		[SVG_TYPE]: "an SVG",
	} as const satisfies Record<FileImageType, string>),
);

/** A file's images would come to more than `maxSize` bytes, the most it keeps of them in all. */
export class FileImagesFull
	extends Schema.TaggedError<FileImagesFull>()("FileImagesFull", {
		/** In bytes. */
		maxSize: Schema.Int,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `A file's images would come to more than ${this.maxSize} bytes`;
	}
	get userMessage() {
		const { amount, unit } = sizeForMembers(this.maxSize);
		return userText`Try fewer or smaller images. Removed images still count toward this file's ${amount} ${unit} limit.`;
	}
}

/** The file keeps no image under `imageId`, or `imageId` is of no form an image's id has. */
export class FileImageNotFound
	extends Schema.TaggedError<FileImageNotFound>()("FileImageNotFound", { imageId: Schema.String })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `The file keeps no image "${this.imageId}"`;
	}
	get userMessage() {
		return userText`That image isn't there.`;
	}
}

/**
 * An editor asked to join a file's live document though it was built for
 * another `LIVE_DOCUMENT_SCHEMA` or another kind of file than this one, or
 * said nothing this version reads of what it was built for. It would delete,
 * for everyone, whatever its schema can't hold, so it is kept out.
 */
export class LiveEditorRefused
	extends Schema.TaggedError<LiveEditorRefused>()("LiveEditorRefused", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "An editor built for another schema or kind of file asked to join a live document";
	}
	get userMessage() {
		return userText`This editor was made for another version of Sugabots. Reload to get the one this file needs.`;
	}
}

export class ArtboardPatchRefused
	extends Schema.TaggedError<ArtboardPatchRefused>()("ArtboardPatchRefused", {
		reason: Schema.Literals([
			"invalid-patch",
			"missing-node",
			"malformed-html",
			"bound-style",
			"unsupported-style",
			"invalid-property",
			"invalid-value",
			"protected-text",
			"invalid-attribute",
			"unsafe-duplicate",
			"overlapping-edits",
			"size-limit",
			"verification-failed",
			"text-diff-limit",
		]),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`This change couldn't be applied to the artboard.`;
	}
}
