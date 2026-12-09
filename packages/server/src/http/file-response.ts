import { mediaTypeEssence } from "@sugabots/contracts";
import type { Stream } from "effect";
import { HttpServerResponse } from "effect/http";

/**
 * A file being served: its bytes, their media type and size, and the name it
 * goes by, where it has one.
 */
interface ServedFile {
	readonly contentType: string;
	/** In bytes, when known before it is sent. */
	readonly size?: number;
	readonly name?: string | undefined;
	readonly stream: Stream.Stream<Uint8Array, unknown>;
}

/**
 * Whether what is at a file's address stays as it is (`unchanging`), as a
 * file kept as it was sent does, or an image named by the digest of its
 * bytes, or is made afresh each time it is asked for (`madeOnRequest`), as a
 * file a document downloads as is, from what the document holds then.
 */
type Lifetime = "unchanging" | "madeOnRequest";

/**
 * Media types a browser may show in place. Anything else, HTML and SVG
 * included, is offered as a download, so a file someone uploaded can never
 * run as a page of the app.
 */
const SHOWN_IN_PLACE = new Set([
	"image/png",
	"image/jpeg",
	"image/gif",
	"image/webp",
	"image/avif",
]);

/** What a browser may keep of a file, by its lifetime: only a private copy, and of one made on request, none. */
const CACHING: Record<Lifetime, string> = {
	unchanging: "private, max-age=31536000, immutable",
	madeOnRequest: "private, no-store",
};

/**
 * A file as a response: its own media type, never sniffed for another, shown
 * in place only when it is a common image, and sandboxed should a browser
 * open it anyway. A browser may keep its copy of an unchanging file.
 */
export function fileResponse(
	file: ServedFile,
	lifetime: Lifetime,
): HttpServerResponse.HttpServerResponse {
	const shownInPlace = SHOWN_IN_PLACE.has(mediaTypeEssence(file.contentType));
	return HttpServerResponse.stream(file.stream, {
		contentType: file.contentType,
		...(file.size === undefined ? {} : { contentLength: file.size }),
		headers: {
			"content-disposition": contentDisposition(shownInPlace ? "inline" : "attachment", file.name),
			"x-content-type-options": "nosniff",
			"content-security-policy": "sandbox",
			"cache-control": CACHING[lifetime],
		},
	});
}

/**
 * RFC 6266: an ASCII `filename` for old browsers, and the exact name, in
 * UTF-8, as `filename*` for the rest.
 */
function contentDisposition(type: "inline" | "attachment", name: string | undefined): string {
	if (name === undefined) return type;
	const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
	const encoded = encodeURIComponent(name).replace(
		/['()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
	return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
