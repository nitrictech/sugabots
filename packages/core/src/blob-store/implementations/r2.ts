import type { R2Bucket, R2MultipartUpload, R2UploadedPart } from "@cloudflare/workers-types";
import { Effect, Option, Stream } from "effect";
import { BlobStore } from "../blob-store.ts";

/**
 * Blobs as objects in an R2 bucket, each under its key, with its media type
 * as the object's `Content-Type`.
 *
 * R2 stores a stream only when its length is known, so `put` stores a blob
 * smaller than `PART_SIZE` in one request and a larger one as a multipart
 * upload, holding one part in memory at a time. Either way the object
 * appears only once it is complete, and a failed upload is aborted.
 */
export const fromR2 = (bucket: R2Bucket): BlobStore.Interface => {
	/** Every object under `prefix`, a page at a time. */
	const pagesUnder = (
		operation: keyof BlobStore.Interface,
		prefix: BlobStore.Key,
		include: ("httpMetadata" | "customMetadata")[],
	) =>
		Stream.paginate(undefined as string | undefined, (cursor) =>
			Effect.map(
				call(operation, () => bucket.list({ prefix: `${prefix}/`, cursor, include })),
				(page) =>
					[[page.objects], page.truncated ? Option.some(page.cursor) : Option.none()] as const,
			),
		);

	return {
		put: (key, { stream, contentType }) =>
			Effect.gen(function* () {
				const httpMetadata = { contentType };
				const uploaded: R2UploadedPart[] = [];
				let upload: R2MultipartUpload | undefined;
				let held: Uint8Array | undefined;
				let size = 0;

				const uploadPart = (part: Uint8Array) =>
					Effect.gen(function* () {
						const started =
							upload ??
							(yield* call("put", () => bucket.createMultipartUpload(key, { httpMetadata })));
						upload = started;
						uploaded.push(yield* call("put", () => started.uploadPart(uploaded.length + 1, part)));
					});

				const write = Effect.gen(function* () {
					// A part is uploaded only once the next arrives, so the last part,
					// which alone may be short, is known when it is uploaded.
					yield* Stream.runForEach(
						inParts(BlobStore.atMost(stream, BlobStore.MAX_SIZE), PART_SIZE),
						(part) => {
							const previous = held;
							held = part;
							size += part.byteLength;
							return previous ? uploadPart(previous) : Effect.void;
						},
					);
					if (!upload) {
						const whole = held ?? new Uint8Array();
						yield* call("put", () => bucket.put(key, whole, { httpMetadata }));
						return { size };
					}
					if (held) yield* uploadPart(held);
					const finished = upload;
					yield* call("put", () => finished.complete(uploaded));
					return { size };
				});

				return yield* write.pipe(
					Effect.onError(() => {
						const unfinished = upload;
						return unfinished
							? call("put", () => unfinished.abort()).pipe(Effect.ignore)
							: Effect.void;
					}),
				);
			}).pipe(Effect.withSpan("BlobStore.put")),
		get: (key) =>
			Effect.gen(function* () {
				const object = yield* call("get", () => bucket.get(key));
				if (!object) return yield* new BlobStore.NotFound({ key });
				const stream = Stream.fromReadableStream({
					evaluate: () => object.body as unknown as ReadableStream<Uint8Array>,
					onError: failure("get"),
				});
				return { stream, contentType: contentTypeOf(object), size: object.size };
			}).pipe(Effect.withSpan("BlobStore.get")),
		delete: (key) =>
			call("delete", () => bucket.delete(key)).pipe(Effect.withSpan("BlobStore.delete")),
		list: (prefix) =>
			Stream.runCollect(pagesUnder("list", prefix, ["httpMetadata"])).pipe(
				Effect.map((pages) =>
					pages.flat().map(
						(object): BlobStore.Entry => ({
							key: object.key as BlobStore.Key,
							contentType: contentTypeOf(object),
							size: object.size,
						}),
					),
				),
				Effect.withSpan("BlobStore.list"),
			),
		deletePrefix: (prefix) =>
			Stream.runForEach(pagesUnder("deletePrefix", prefix, []), (objects) =>
				objects.length === 0
					? Effect.void
					: call("deletePrefix", () => bucket.delete(objects.map((object) => object.key))),
			).pipe(Effect.withSpan("BlobStore.deletePrefix")),
	};
};

/**
 * How much of a blob `put` holds in memory before uploading it as a part.
 * R2 needs every part but the last to be at least 5 MiB and all the same size.
 */
const PART_SIZE = 8 * 1024 * 1024;

/**
 * R2's codes for a request it will go on refusing until its configuration
 * changes: 10002, credentials missing or invalid; 10006, no such bucket.
 * See https://developers.cloudflare.com/r2/api/error-codes/.
 */
const REFUSING_CODES = new Set([10002, 10006]);

/** `stream` cut into parts of exactly `size` bytes, but for a shorter last one. */
function inParts<E>(stream: Stream.Stream<Uint8Array, E>, size: number) {
	return stream.pipe(
		Stream.mapAccum(
			() => ({ chunks: [] as Uint8Array[], length: 0 }),
			(pending, chunk: Uint8Array) => {
				const chunks = [...pending.chunks, chunk];
				const length = pending.length + chunk.byteLength;
				if (length < size) return [{ chunks, length }, []] as const;
				const joined = Buffer.concat(chunks, length);
				const parts: Uint8Array[] = [];
				let offset = 0;
				for (; length - offset >= size; offset += size) {
					parts.push(joined.subarray(offset, offset + size));
				}
				const rest = joined.subarray(offset);
				return [
					{ chunks: rest.byteLength > 0 ? [rest] : [], length: rest.byteLength },
					parts,
				] as const;
			},
			{
				onHalt: ({ chunks, length }) => (length > 0 ? [Buffer.concat(chunks, length)] : []),
			},
		),
	);
}

function contentTypeOf(object: { httpMetadata?: { contentType?: string } }): string {
	return object.httpMetadata?.contentType ?? "application/octet-stream";
}

function call<A>(operation: keyof BlobStore.Interface, request: () => Promise<A>) {
	return Effect.tryPromise({ try: request, catch: failure(operation) });
}

/** The binding names its error by a code, given as `code` and at the end of the message. */
const failure =
	(operation: keyof BlobStore.Interface) =>
	(cause: unknown): BlobStore.Failure => {
		const code =
			typeof cause === "object" && cause !== null && "code" in cause
				? Number(cause.code)
				: Number(/\((\d+)\)$/.exec(String((cause as Error | undefined)?.message))?.[1]);
		return REFUSING_CODES.has(code)
			? new BlobStore.Rejected({ operation, provider: "r2", cause })
			: new BlobStore.Unavailable({ operation, provider: "r2", cause });
	};
