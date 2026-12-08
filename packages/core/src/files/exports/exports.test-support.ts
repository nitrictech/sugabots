import { type FileImageIds, fileImageAddress, ownImageAt } from "@sugabots/contracts/http";
import { Effect, Stream } from "effect";
import type { FileDownloads } from "./downloads.ts";
import { type OfficePackage, withImagesStreamedIn } from "./package-images.ts";
import { type OfficeImage, officeImageIn } from "./render-input.ts";

/** `kept`, by address, as a Word or PowerPoint file's `imageOf` gives them, and their bytes by id. */
export function keptImagesOf(kept: ReadonlyMap<string, FileDownloads.Image>, fileId: string) {
	const byId = new Map(
		[...kept].flatMap(([address, image]) => {
			const ids = ownImageAt(address, { fileId });
			return ids ? [[ids.imageId, image] as const] : [];
		}),
	);
	return {
		imageOf: (ids: FileImageIds) => {
			const image = kept.get(fileImageAddress(ids));
			return Effect.succeed<OfficeImage | undefined>(
				image && officeImageIn(Uint8Array.from(image.bytes)),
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

/** `download`, its bytes read to their end, as a browser receives them. */
export async function downloaded<D extends { readonly stream: Stream.Stream<Uint8Array, unknown> }>(
	download: D | Promise<D>,
) {
	const { stream, ...rest } = await download;
	const chunks = await Effect.runPromise(Stream.runCollect(stream));
	return { ...rest, bytes: Uint8Array.from(Buffer.concat(chunks)) };
}
