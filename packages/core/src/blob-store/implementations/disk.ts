import type { Fetcher } from "@cloudflare/workers-types";
import { Effect, Option, Schema, Stream } from "effect";
import type { Ids } from "../../ids/ids.ts";
import { BlobStore } from "../blob-store.ts";

/**
 * Blobs as files in the directory that workerd's `disk` service serves,
 * which must be `writable`. That service answers GET, HEAD, PUT and DELETE
 * on paths below it, lists a directory as JSON, moves a PUT's file into
 * place only once its upload ends, and deletes a directory with everything
 * in it.
 *
 * Each key is a directory: `chats/a/files/1` is `chats/a/files/1/`, so a key
 * can name a blob and hold others beneath it at once. Each segment is
 * percent-encoded with its dots too, so no segment can be `..`, start with
 * the `.` the service hides, or start with the `@` of the store's own files.
 * The directory holds the blob's bytes in a file named once, `@data-<id>`,
 * and `@blob`, which names that file and records the blob's media type and
 * size.
 *
 * Inside workerd, an upload whose stream fails still ends as a complete
 * PUT, so `put` writes the bytes to a new file, checks its size, and only
 * then replaces `@blob`, a small file written in one piece, deleting the
 * file it named. Two `put`s to one key at once may leave a file nothing
 * names, which goes when the key is deleted.
 *
 * `delete` leaves the directories it empties: removing one would also remove
 * a blob put beneath it meanwhile, since the service cannot remove a
 * directory only while it is empty. `deletePrefix` removes the prefix's own
 * directory when nothing is left in it, so deleting what owns a folder leaves
 * nothing behind; a blob put under the prefix while it is deleted may go too.
 */
export const fromDisk = (directory: Fetcher, ids: Ids.Interface): BlobStore.Interface => {
	const send = (operation: keyof BlobStore.Interface, url: string, init?: RequestInit) =>
		Effect.tryPromise({
			try: () => directory.fetch(url, init as never) as unknown as Promise<Response>,
			catch: unavailable(operation),
		});

	/** `response` when it succeeded, `None` when it found nothing, and a failure otherwise. */
	const found = (operation: keyof BlobStore.Interface, response: Response) =>
		Effect.gen(function* () {
			if (response.ok) return Option.some(response);
			yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());
			if (response.status === NOT_FOUND) return Option.none<Response>();
			return yield* refused(operation, response.status);
		});

	const remove = (operation: keyof BlobStore.Interface, url: string) =>
		send(operation, url, { method: "DELETE" }).pipe(
			Effect.flatMap((response) => found(operation, response)),
			Effect.asVoid,
		);

	/** What `key`'s `@blob` records, if there is one. */
	const pointerOf = (operation: keyof BlobStore.Interface, key: BlobStore.Key) =>
		Effect.gen(function* () {
			const response = yield* found(operation, yield* send(operation, fileUrl(key, BLOB_FILE)));
			if (Option.isNone(response)) return Option.none<Pointer>();
			const text = yield* Effect.tryPromise({
				try: () => response.value.text(),
				catch: unavailable(operation),
			});
			return Option.some(yield* Effect.orDie(decodePointer(text)));
		});

	/** The entries of `key`'s directory, or none if it has no directory. */
	const entriesOf = (operation: keyof BlobStore.Interface, key: BlobStore.Key) =>
		Effect.gen(function* () {
			const response = yield* found(operation, yield* send(operation, `${directoryUrl(key)}/`));
			if (Option.isNone(response)) return [];
			return yield* Effect.tryPromise({
				try: () => response.value.json() as Promise<DirectoryEntry[]>,
				catch: unavailable(operation),
			});
		});

	/** The keys of the directories strictly beneath `key`'s, at any depth. */
	const keysBeneath = (key: BlobStore.Key): Effect.Effect<BlobStore.Key[], BlobStore.Failure> =>
		Effect.gen(function* () {
			const children = (yield* entriesOf("list", key)).filter(isKeyDirectory);
			const beneath = yield* Effect.forEach(children, (entry) => {
				const child = `${key}/${decodeURIComponent(entry.name)}` as BlobStore.Key;
				return Effect.map(keysBeneath(child), (below) => [child, ...below]);
			});
			return beneath.flat();
		});

	/**
	 * The bytes file `key`'s `@blob` names, opened. A `put` that replaces the
	 * blob deletes the file it read, so it reads `@blob` again.
	 */
	const open = (key: BlobStore.Key) =>
		Effect.gen(function* () {
			for (let attempt = 0; attempt < OPEN_ATTEMPTS; attempt++) {
				const pointer = yield* pointerOf("get", key);
				if (Option.isNone(pointer)) break;
				const response = yield* found("get", yield* send("get", fileUrl(key, pointer.value.file)));
				if (Option.isSome(response)) return { pointer: pointer.value, response: response.value };
			}
			return yield* new BlobStore.NotFound({ key });
		});

	/** Writes `stream` to a new file under `key`, returning its name and size once stored whole. */
	const writeBytes = <E>(key: BlobStore.Key, stream: Stream.Stream<Uint8Array, E>) =>
		Effect.gen(function* () {
			const file = `${DATA_FILE_PREFIX}${yield* ids.random}`;
			// Kept so a failed stream fails `put` with its own error, not with the
			// transport's report of the upload it cut short.
			let streamFailure = Option.none<E | BlobStore.TooLarge>();
			let size = 0;
			const content = BlobStore.atMost(stream, BlobStore.MAX_SIZE).pipe(
				Stream.tap((chunk) =>
					Effect.sync(() => {
						size += chunk.byteLength;
					}),
				),
				Stream.tapError((error) =>
					Effect.sync(() => {
						streamFailure = Option.some(error);
					}),
				),
			);
			const write = Effect.gen(function* () {
				const sent = yield* Effect.exit(
					send("put", fileUrl(key, file), {
						method: "PUT",
						body: Stream.toReadableStream(content),
						// Node's fetch, which tests use, sends a stream only when told it may.
						duplex: "half",
					} as RequestInit),
				);
				if (Option.isSome(streamFailure)) return yield* Effect.fail(streamFailure.value);
				const written = yield* found("put", yield* sent);
				if (Option.isNone(written)) return yield* refused("put", NOT_FOUND);
				const stored = yield* send("put", fileUrl(key, file), { method: "HEAD" });
				const storedSize = Number(stored.headers.get("content-length"));
				if (!stored.ok || storedSize !== size) {
					const cause = new Error(`Stored ${storedSize} of the ${size} bytes sent`);
					return yield* new BlobStore.Unavailable({ operation: "put", provider: "disk", cause });
				}
				return { file, size };
			});
			return yield* write.pipe(
				Effect.onError(() => remove("put", fileUrl(key, file)).pipe(Effect.ignore)),
			);
		});

	return {
		put: <E>(key: BlobStore.Key, { stream, contentType }: BlobStore.Content<E>) =>
			Effect.gen(function* () {
				const replaced = yield* pointerOf("put", key);
				const { file, size } = yield* writeBytes(key, stream);
				yield* send("put", fileUrl(key, BLOB_FILE), {
					method: "PUT",
					body: encodePointer({ file, contentType, size }),
				}).pipe(
					Effect.flatMap((response) => found("put", response)),
					Effect.onError(() => remove("put", fileUrl(key, file)).pipe(Effect.ignore)),
				);
				if (Option.isSome(replaced)) {
					yield* remove("put", fileUrl(key, replaced.value.file)).pipe(Effect.ignore);
				}
				return { size };
			}).pipe(Effect.withSpan("BlobStore.put")),
		get: (key) =>
			Effect.gen(function* () {
				const { pointer, response } = yield* open(key);
				const body = response.body as ReadableStream<Uint8Array>;
				const stream = Stream.fromReadableStream({
					evaluate: () => body,
					onError: unavailable("get"),
				});
				return { stream, contentType: pointer.contentType, size: pointer.size };
			}).pipe(Effect.withSpan("BlobStore.get")),
		delete: (key) =>
			Effect.gen(function* () {
				// `@blob` goes first, so the blob is gone to `get` even if this stops part-way.
				yield* remove("delete", fileUrl(key, BLOB_FILE));
				const files = (yield* entriesOf("delete", key)).filter(isDataFile);
				yield* Effect.forEach(files, (entry) => remove("delete", fileUrl(key, entry.name)), {
					discard: true,
				});
			}).pipe(Effect.withSpan("BlobStore.delete")),
		list: (prefix) =>
			Effect.gen(function* () {
				const keys = yield* keysBeneath(prefix);
				const entries = yield* Effect.forEach(
					keys,
					(key) =>
						Effect.map(
							pointerOf("list", key),
							Option.map(({ contentType, size }): BlobStore.Entry => ({ key, contentType, size })),
						),
					{ concurrency: LIST_CONCURRENCY },
				);
				return entries
					.filter(Option.isSome)
					.map((entry) => entry.value)
					.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
			}).pipe(Effect.withSpan("BlobStore.list")),
		deletePrefix: (prefix) =>
			Effect.gen(function* () {
				const children = (yield* entriesOf("deletePrefix", prefix)).filter(isKeyDirectory);
				yield* Effect.forEach(
					children,
					(entry) =>
						remove("deletePrefix", `${directoryUrl(prefix)}/${encodeURIComponent(entry.name)}/`),
					{ discard: true },
				);
				if ((yield* entriesOf("deletePrefix", prefix)).length === 0) {
					yield* remove("deletePrefix", `${directoryUrl(prefix)}/`);
				}
			}).pipe(Effect.withSpan("BlobStore.deletePrefix")),
	};
};

/** What a key's `@blob` holds: the file of its bytes, and what `get` reports of them. */
const Pointer = Schema.Struct({
	file: Schema.String,
	contentType: Schema.String,
	size: Schema.Number,
});

type Pointer = typeof Pointer.Type;

const decodePointer = Schema.decodeUnknownEffect(Schema.fromJsonString(Pointer));

const encodePointer = (pointer: Pointer) => JSON.stringify(pointer);

interface DirectoryEntry {
	name: string;
	type: string;
}

/** Any origin reaches the service the binding names. */
const ORIGIN = "http://blobs";

const BLOB_FILE = "@blob";

const DATA_FILE_PREFIX = "@data-";

const NOT_FOUND = 404;

/** How many times `get` reads `@blob` again when a `put` deleted the file it named. */
const OPEN_ATTEMPTS = 3;

/** How many blobs `list` reads the details of at once. */
const LIST_CONCURRENCY = 16;

function directoryUrl(key: BlobStore.Key): string {
	const names = key.split("/").map((segment) => encodeURIComponent(directoryName(segment)));
	return `${ORIGIN}/${names.join("/")}`;
}

function fileUrl(key: BlobStore.Key, file: string): string {
	return `${directoryUrl(key)}/${encodeURIComponent(file)}`;
}

/** The directory holding a key's segment: never `.`, `..`, hidden, nor one of the store's files. */
function directoryName(segment: string): string {
	return encodeURIComponent(segment).replaceAll(".", "%2E");
}

function isKeyDirectory(entry: DirectoryEntry): boolean {
	return entry.type === "directory" && !entry.name.startsWith("@") && !entry.name.startsWith(".");
}

function isDataFile(entry: DirectoryEntry): boolean {
	return entry.type === "file" && entry.name.startsWith(DATA_FILE_PREFIX);
}

const unavailable =
	(operation: keyof BlobStore.Interface) =>
	(cause: unknown): BlobStore.Failure =>
		new BlobStore.Unavailable({ operation, provider: "disk", cause });

/**
 * A server error or throttling may pass; any other refusal, such as a PUT to
 * a service that is not `writable`, lasts until its configuration changes.
 */
const refused = (operation: keyof BlobStore.Interface, status: number) => {
	const cause = new Error(`The disk service answered ${status}`);
	return Effect.fail(
		status >= 500 || status === 429
			? new BlobStore.Unavailable({ operation, provider: "disk", cause })
			: new BlobStore.Rejected({ operation, provider: "disk", cause }),
	);
};
