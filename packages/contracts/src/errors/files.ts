import { type DomainError, type UserText, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";
import { type FileImageType, fileImageTypeSchema, writtenFileKindSchema } from "../files.ts";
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

export class WordExportFailed
	extends Schema.TaggedError<WordExportFailed>()("WordExportFailed", { cause: Schema.Defect() })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`This file could not be converted to Word. You can still open and edit it in Sugabots.`;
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
		missing: Schema.Literals(["kindAndTitle", "baseVersion", "baseRevision"]),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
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
 * A change would lose a pending suggestion in a moved block, or the bot
 * must suggest a change to a file title or a block that cannot carry suggestion marks.
 */
export class SuggestionBlocked
	extends Schema.TaggedError<SuggestionBlocked>()("SuggestionBlocked", {
		reason: Schema.optional(Schema.Literals(["pendingMove", "title"])),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		if (this.reason === "title")
			return userText`A file title cannot be suggested. The title and content were left as they were. To suggest a content change, keep the current title.`;
		if (this.reason === "pendingMove")
			return userText`Moving these blocks could lose a pending suggestion. Settle the suggestion before moving them. Nothing was changed.`;
		return userText`This change answers an edit request, so it has to be shown as a suggestion, and a suggestion can't be shown inside a code block. Nothing was changed. Say so, and ask the member who made the request to change the code block themselves.`;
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
		return userText`This version of Sugabots cannot read the whole file. Downloading or changing it would leave out some content.`;
	}
}

/** Reasons to refuse a bot's deck write before changing any slide. */
const deckHtmlRefusalSchema = Schema.Union([
	Schema.Literals(["saysNothing", "imagePlacement"]),
	deckUnreadableSchema,
]);

/** What a bot is told for each reason its HTML for a deck was refused. */
const DECK_HTML_REFUSALS: Record<typeof deckHtmlRefusalSchema.Type, UserText> = {
	imagePlacement: userText`The slide could not embed that picture. Retry file_edit with newText as an array of three parts: the HTML up to and including <p>, the imageAttachment object, and the HTML starting with </p>. The object supplies the whole image. Nothing was changed.`,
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

/**
 * An image a member asked a file to keep said it was of `type`, but its
 * bytes are another kind of image, or none: it would be served as `type`,
 * so it must be one.
 */
export class FileImageNotOfType
	extends Schema.TaggedError<FileImageNotOfType>()("FileImageNotOfType", {
		type: Schema.String,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		if (!Schema.is(fileImageTypeSchema)(this.type)) return `Unsupported image type: ${this.type}`;
		return `An image said to be ${this.type} holds bytes of another kind`;
	}
	get userMessage() {
		return Schema.is(fileImageTypeSchema)(this.type)
			? userText`This image says it is a ${IMAGE_TYPE_NAMES[this.type]}, but its content isn't one.`
			: userText`Choose a PNG, JPEG, GIF or WebP image to embed.`;
	}
}

/** What members call each kind of image a file keeps. */
const IMAGE_TYPE_NAMES = {
	"image/png": "PNG",
	"image/jpeg": "JPEG",
	"image/gif": "GIF",
	"image/webp": "WebP",
} as const satisfies Record<FileImageType, string>;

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
		return userText`A file keeps ${amount} ${unit} of images at most, and this image would take it past that.`;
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
