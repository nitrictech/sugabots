import { Readable } from "node:stream";
import { Cause, Effect, Exit, Stream } from "effect";
import JSZip from "jszip";
import { placeholderOf, type RasterHeader } from "./image-headers.ts";

/** Where `imageId`'s placeholder is, and whether its EXIF orientation is reset when it is put there. */
export interface PackagedImage {
	readonly part: string;
	readonly imageId: string;
	readonly resetOrientation?: true;
}

/** A Word or PowerPoint file with a placeholder per image, and where they are. */
export interface OfficePackage {
	readonly bytes: Uint8Array;
	readonly images: readonly PackagedImage[];
}

/** The parts in `folder` of `zip` holding the placeholder of one of `images`, whose headers they are by id. */
export async function placedImagesIn(
	zip: JSZip,
	folder: string,
	images: ReadonlyMap<string, RasterHeader>,
): Promise<PackagedImage[]> {
	const byPlaceholder = new Map(
		[...images].map(([imageId, header]) => [latin1(placeholderOf(header, imageId)), imageId]),
	);
	const parts = Object.values(zip.files).filter(
		(entry) => !entry.dir && entry.name.startsWith(folder),
	);
	const placed = await Promise.all(
		parts.map(async (part) => {
			const imageId = byPlaceholder.get(latin1(await part.async("uint8array")));
			return imageId ? [{ part: part.name, imageId }] : [];
		}),
	);
	return placed.flat();
}

const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");

/**
 * `office` with each image read into its placeholder's part as it is reached,
 * stored with its size and checksum before its bytes, as streaming ZIP readers need.
 */
export function withImagesStreamedIn<E>(
	office: OfficePackage,
	imageBytes: (imageId: string) => Stream.Stream<Uint8Array, E>,
): Stream.Stream<Uint8Array, E> {
	return Stream.unwrap(
		Effect.promise(async () => {
			// No folder entries beyond the package's own: PowerPoint's leaves them out (`filesOf`).
			const zip = await JSZip.loadAsync(office.bytes, { createFolders: false });
			const reads = new AbortController();
			for (const image of office.images) {
				const bytes = Readable.from(wholeImage(image, imageBytes, reads.signal), {
					objectMode: false,
				});
				zip.file(image.part, bytes, { binary: true, compression: "STORE", createFolders: false });
			}
			return Stream.fromReadableStream({
				evaluate: () => zippedOf(zip),
				onError: (error) => error,
			}).pipe(
				// An image's failure comes through JSZip as the cause its stream failed with.
				Stream.catch((error) =>
					Cause.isCause(error) ? Stream.failCause(error as Cause.Cause<E>) : Stream.die(error),
				),
				Stream.ensuring(Effect.sync(() => reads.abort())),
			);
		}),
	);
}

// JSZip's own generateNodeStream reads ahead of a stalled download and can't be destroyed.
function zippedOf(zip: JSZip): ReadableStream<Uint8Array> {
	const zipping = zip.generateInternalStream({
		type: "uint8array",
		streamFiles: false,
		compression: "DEFLATE",
	});
	// A pause leaves the piece JSZip is passing on to arrive, which a cancelled stream would refuse.
	let cancelled = false;
	return new ReadableStream<Uint8Array>(
		{
			start(zipped) {
				zipping
					.on("data", (bytes) => {
						if (cancelled) return;
						zipped.enqueue(bytes);
						if ((zipped.desiredSize ?? 0) <= 0) zipping.pause();
					})
					.on("error", (error) => {
						if (!cancelled) zipped.error(error);
					})
					.on("end", () => {
						if (!cancelled) zipped.close();
					});
			},
			pull: () => {
				zipping.resume();
			},
			cancel: () => {
				cancelled = true;
				zipping.pause();
			},
		},
		{ highWaterMark: 1 },
	);
}

async function* wholeImage<E>(
	{ imageId, resetOrientation }: PackagedImage,
	imageBytes: (imageId: string) => Stream.Stream<Uint8Array, E>,
	signal: AbortSignal,
) {
	const read = await Effect.runPromiseExit(Stream.runCollect(imageBytes(imageId)), { signal });
	if (Exit.isFailure(read)) throw read.cause;
	const bytes = Buffer.concat(read.value);
	yield resetOrientation ? withOrientationUpright(bytes) : bytes;
}

/** A JPEG's markers: the start of its scan, after which no more of its headers come, and an APP1 segment, which may hold its EXIF. */
const START_OF_SCAN = 0xda;
const APP1 = 0xe1;

/** The tag of EXIF's orientation, and the orientation that shows a picture as it is stored. */
const ORIENTATION_TAG = 0x0112;
const AS_STORED = 1;

/** A copy of the JPEG `bytes` whose EXIF says it is upright, as the file turns it itself (`pictureAt`). */
function withOrientationUpright(bytes: Uint8Array): Uint8Array {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; ) {
		const marker = bytes[at + 1];
		const length = view.getUint16(at + 2);
		if (marker === START_OF_SCAN) break;
		const tiff = at + 10;
		const isExif =
			marker === APP1 && String.fromCharCode(...bytes.subarray(at + 4, at + 8)) === "Exif";
		if (isExif && tiff + 8 <= bytes.length) {
			const little = bytes[tiff] === 0x49;
			const directory = tiff + view.getUint32(tiff + 4, little);
			const entries = directory + 2 <= bytes.length ? view.getUint16(directory, little) : 0;
			for (let entry = directory + 2; entry < directory + 2 + entries * 12; entry += 12) {
				if (entry + 12 > bytes.length) break;
				if (view.getUint16(entry, little) !== ORIENTATION_TAG) continue;
				const copy = new Uint8Array(bytes);
				new DataView(copy.buffer).setUint16(entry + 8, AS_STORED, little);
				return copy;
			}
		}
		at += 2 + length;
	}
	return bytes;
}
