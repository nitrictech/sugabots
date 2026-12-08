import { crc32 } from "node:zlib";
import { RASTER_IMAGE_TYPES, rasterImageTypeOf } from "@sugabots/contracts";
import { Schema } from "effect";
import { imageSize } from "image-size";

/** What an export needs of a raster image, without its pixels: sizes as stored, and its EXIF orientation as `image-size` reads it. */
export const rasterHeaderSchema = Schema.Struct({
	contentType: Schema.Literals(RASTER_IMAGE_TYPES),
	byteLength: Schema.Number,
	width: Schema.Number,
	height: Schema.Number,
	orientation: Schema.optional(Schema.Number),
});
export type RasterHeader = typeof rasterHeaderSchema.Type;

/** The header of the raster image `bytes`: `undefined` when they are of no raster kind or say no size. */
export function rasterHeaderOf(bytes: Uint8Array): RasterHeader | undefined {
	const contentType = rasterImageTypeOf(bytes);
	if (!contentType) return undefined;
	let size: ReturnType<typeof imageSize>;
	try {
		size = imageSize(bytes);
	} catch {
		return undefined;
	}
	const { width, height, orientation } = size;
	if (!width || !height) return undefined;
	return { contentType, byteLength: bytes.byteLength, width, height, orientation };
}

/**
 * What Word's and PowerPoint's writers are given in place of an image, so
 * the file they write stays small. They read only its size, so it is a PNG
 * header of the image's size, whatever its kind, ending with the image's id
 * so each image's placeholder is its own.
 */
export function placeholderOf({ width, height }: RasterHeader, imageId: string): Uint8Array {
	const size = Buffer.alloc(13);
	size.writeUInt32BE(width, 0);
	size.writeUInt32BE(height, 4);
	size.set([8, 6], 8);
	return Buffer.concat([
		PNG_SIGNATURE,
		pngChunk("IHDR", size),
		pngChunk("IEND", Buffer.alloc(0)),
		Buffer.from(imageId, "latin1"),
	]);
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Buffer): Buffer {
	const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	const checksum = Buffer.alloc(4);
	checksum.writeUInt32BE(crc32(body));
	return Buffer.concat([length, body, checksum]);
}
