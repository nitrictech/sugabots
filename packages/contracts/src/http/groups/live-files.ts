import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api";
import { FILE_IMAGE_PATH, fileImageTypeSchema } from "../../files.ts";
import { uuidOrStringSchema } from "../../uuid.ts";
import {
	BadRequest,
	Conflict,
	Forbidden,
	NotFound,
	PayloadTooLarge,
	ServiceUnavailable,
} from "../errors.ts";
import { Session } from "../middleware.ts";
import { ServedOperation } from "../served.ts";

/** A file members edit live, by its id; one that is no id is answered as one nobody reaches. */
const aLiveFile = { fileId: uuidOrStringSchema };

/**
 * A file members edit live as bytes: the images it keeps, going in and
 * coming out, and the files it downloads as. Written by hand, because the
 * bytes are the request's body or the response's, not JSON.
 */
export class LiveFilesApi extends HttpApiGroup.make("liveFiles")
	.add(
		/**
		 * Keeps an image for the file to show. The body is the image's bytes, and
		 * `type` its media type. Answers the address the file refers to it by;
		 * the same image kept again answers the same address.
		 */
		HttpApiEndpoint.post("keepImage", "/files/:fileId/images", {
			params: aLiveFile,
			query: { type: fileImageTypeSchema },
			payload: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
			success: Schema.Struct({ address: Schema.String }).pipe(HttpApiSchema.status(201)),
			error: [BadRequest, PayloadTooLarge, Conflict, NotFound, Forbidden],
		}).annotate(ServedOperation, "files.keepImage"),
		/**
		 * An image the file keeps, with its own media type. Its id is checked
		 * where it is read, so an id of no form an image's has is not found.
		 */
		HttpApiEndpoint.get("image", FILE_IMAGE_PATH, {
			params: { ...aLiveFile, imageId: Schema.String },
			success: HttpApiSchema.StreamUint8Array(),
			error: [NotFound, Forbidden],
		}).annotate(ServedOperation, "files.image"),
		/** A markdown file as a Word file, to save, named after its title. */
		HttpApiEndpoint.get("downloadWord", "/files/:fileId/word", {
			params: aLiveFile,
			success: HttpApiSchema.StreamUint8Array(),
			error: [NotFound, Forbidden, Conflict, ServiceUnavailable],
		}).annotate(ServedOperation, "files.downloadWord"),
		/**
		 * A deck as a PowerPoint file, to save, named after its title. A deck that
		 * can't be read, or whose tables are too large for the file, is a
		 * conflict: the deck stands in the way, not the request.
		 */
		HttpApiEndpoint.get("downloadPowerPoint", "/files/:fileId/powerpoint", {
			params: aLiveFile,
			success: HttpApiSchema.StreamUint8Array(),
			error: [NotFound, Forbidden, Conflict, ServiceUnavailable],
		}).annotate(ServedOperation, "files.downloadPowerPoint"),
		/** A document or deck as a PDF named after its title. A deck gets one page per slide. */
		HttpApiEndpoint.get("downloadPdf", "/files/:fileId/pdf", {
			params: aLiveFile,
			success: HttpApiSchema.StreamUint8Array(),
			error: [NotFound, Forbidden, Conflict, ServiceUnavailable],
		}).annotate(ServedOperation, "files.downloadPdf"),
		/** A board as a ZIP of standalone HTML, at its live or numbered version. */
		HttpApiEndpoint.get("downloadBoard", "/files/:fileId/board.zip", {
			params: aLiveFile,
			query: {
				version: Schema.optionalKey(
					Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(0)),
				),
			},
			success: HttpApiSchema.StreamUint8Array(),
			error: [BadRequest, NotFound, Forbidden, ServiceUnavailable],
		}).annotate(ServedOperation, "files.downloadBoard"),
	)
	.middleware(Session) {}
