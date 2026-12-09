import type { FileImageType } from "@sugabots/contracts";
import { type FileImageIds, fileImageAddress, ownImageAt } from "@sugabots/contracts/http";
import { Effect, Stream } from "effect";
import { type OfficePackage, withImagesStreamedIn } from "./package-images.ts";
import { type ExportImage, exportImageIn } from "./render-input.ts";

/** An image a file keeps, as a test holds it. */
export interface KeptBytes {
	readonly contentType: FileImageType;
	readonly bytes: Uint8Array;
}

/** `kept`, by address, as an export's `imageOf` gives them, and their bytes by id. */
export function keptImagesOf(kept: ReadonlyMap<string, KeptBytes>, fileId: string) {
	const byId = new Map(
		[...kept].flatMap(([address, image]) => {
			const ids = ownImageAt(address, { fileId });
			return ids ? [[ids.imageId, image] as const] : [];
		}),
	);
	return {
		imageOf: (ids: FileImageIds, kinds?: ReadonlySet<FileImageType>) => {
			const image = kept.get(fileImageAddress(ids));
			return Effect.succeed<ExportImage | undefined>(
				image && (kinds?.has(image.contentType) ?? true)
					? exportImageIn(Uint8Array.from(image.bytes))
					: undefined,
			);
		},
		imageBytes: (imageId: string) => Effect.succeed(byId.get(imageId)?.bytes),
	};
}

/** The file `office` becomes as a download sends it, each image's bytes given by `imageBytes`. */
export const officeFileOf = (
	office: OfficePackage,
	imageBytes: (imageId: string) => Effect.Effect<Uint8Array | undefined>,
) =>
	Effect.runPromise(
		Stream.runCollect(
			withImagesStreamedIn(office, (imageId) =>
				Stream.unwrap(
					Effect.map(imageBytes(imageId), (bytes) => {
						if (!bytes) throw new Error(`No image ${imageId} for the package`);
						return Stream.succeed(bytes);
					}),
				),
			),
		).pipe(Effect.map((chunks) => Uint8Array.from(Buffer.concat(chunks)))),
	);

/** The bytes `write` is given while `render` runs, in order. */
export const writtenBy = <E, R>(
	render: (write: (bytes: Uint8Array) => Effect.Effect<void>) => Effect.Effect<void, E, R>,
) =>
	Effect.suspend(() => {
		const chunks: Uint8Array[] = [];
		return Effect.as(
			render((bytes) => Effect.sync(() => chunks.push(bytes))),
			chunks,
		).pipe(Effect.map((written) => Uint8Array.from(Buffer.concat(written))));
	});

/** `download`, its bytes read to their end, as a browser receives them. */
export async function downloaded<D extends { readonly stream: Stream.Stream<Uint8Array, unknown> }>(
	download: D | Promise<D>,
) {
	const { stream, ...rest } = await download;
	const chunks = await Effect.runPromise(Stream.runCollect(stream));
	return { ...rest, bytes: Uint8Array.from(Buffer.concat(chunks)) };
}
