import { crc32 } from "node:zlib";
import { FileImageNotFound } from "@sugabots/contracts/errors/files";
import { Effect, Stream } from "effect";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { placeholderOf, type RasterHeader } from "./image-headers.ts";
import { type OfficePackage, placedImagesIn, withImagesStreamedIn } from "./package-images.ts";

/*
 * A Word or PowerPoint file sent with its images streamed into it, read from
 * its start, as a reader that streams a ZIP reads it, rather than from its
 * directory at the end.
 */

const IMAGE_ID = "a".repeat(64);
const OTHER_IMAGE_IDS = [..."bcdefgh"].map((letter) => letter.repeat(64));

/** The images a download that has stopped taking its bytes holds: the one on its way out, the one queued after it, and the one JSZip reads before it pauses. */
const HELD_AT_MOST = 3;

/** An image's bytes, made up. */
const IMAGE = Uint8Array.from({ length: 300_000 }, (_, index) => (index * 7) % 251);

const HEADER: RasterHeader = {
	contentType: "image/jpeg",
	byteLength: IMAGE.byteLength,
	width: 4,
	height: 2,
	orientation: 1,
};

/** `IMAGE` in pieces of 100,000 bytes, as a blob store reads it. */
const imageInPieces = Stream.fromIterable([0, 100_000, 200_000]).pipe(
	Stream.map((at) => IMAGE.subarray(at, at + 100_000)),
);

describe("an Office file sent with its images streamed in", () => {
	it("gives each part's size and checksum before its bytes", async () => {
		const chunks = await Effect.runPromise(
			Stream.runCollect(withImagesStreamedIn(await officeWith([IMAGE_ID]), () => imageInPieces)),
		);

		const entries = [...localEntriesIn(Buffer.concat(chunks))];
		expect(entries.filter(({ flags }) => flags & SIZES_AFTER_DATA)).toEqual([]);
		const image = entries.find(({ name }) => name === "word/media/image-1.jpeg");
		expect(image?.data).toEqual(Buffer.from(IMAGE));
		expect(image?.checksum).toBe(crc32(IMAGE));
	});

	it("stops reading its images once its download is abandoned", async () => {
		let read = false;
		const slowThenGone = Stream.fromEffect(
			Effect.sleep("20 millis").pipe(
				Effect.andThen(() => {
					read = true;
					return Effect.fail(new FileImageNotFound({ imageId: IMAGE_ID }));
				}),
			),
		);

		const sent = withImagesStreamedIn(await officeWith([IMAGE_ID]), () => slowThenGone);
		await Effect.runPromise(Stream.runDrain(Stream.take(sent, 1)));
		await Effect.runPromise(Effect.sleep("100 millis"));

		expect(read).toBe(false);
	});

	it("reads only a few images ahead of a download that has stopped taking its bytes", async () => {
		let read = 0;
		const office = await officeWith([IMAGE_ID, ...OTHER_IMAGE_IDS]);
		const sent = withImagesStreamedIn(office, () =>
			Stream.suspend(() => {
				read++;
				return imageInPieces;
			}),
		);

		await Effect.runPromise(
			Effect.scoped(
				Effect.gen(function* () {
					const pull = yield* Stream.toPull(sent);
					yield* pull;
					yield* Effect.sleep("100 millis");
				}),
			),
		);

		expect(read).toBeLessThanOrEqual(HELD_AT_MOST);
	});
});

/** A Word file's package holding a document and a placeholder for `IMAGE` under each of `imageIds`. */
async function officeWith(imageIds: readonly string[]): Promise<OfficePackage> {
	const zip = new JSZip();
	zip.file("word/document.xml", `<w:document>${"<w:p/>".repeat(1000)}</w:document>`);
	for (const [index, imageId] of imageIds.entries()) {
		zip.file(`word/media/image-${index + 1}.jpeg`, placeholderOf(HEADER, imageId));
	}
	return {
		bytes: new Uint8Array(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })),
		images: await placedImagesIn(
			zip,
			"word/media/",
			new Map(imageIds.map((imageId) => [imageId, HEADER])),
		),
	};
}

/** The flag saying an entry's checksum and sizes follow its data rather than its header. */
const SIZES_AFTER_DATA = 0x0008;

/** The entries of the ZIP `zip` as its local headers give them, each one's data taken by the size its header says. */
function* localEntriesIn(zip: Buffer) {
	for (let at = 0; zip.readUInt32LE(at) === 0x04034b50; ) {
		const nameLength = zip.readUInt16LE(at + 26);
		const dataAt = at + 30 + nameLength + zip.readUInt16LE(at + 28);
		const dataEnd = dataAt + zip.readUInt32LE(at + 18);
		yield {
			name: zip.toString("utf8", at + 30, at + 30 + nameLength),
			flags: zip.readUInt16LE(at + 6),
			checksum: zip.readUInt32LE(at + 14),
			data: zip.subarray(dataAt, dataEnd),
		};
		at = dataEnd;
	}
}
