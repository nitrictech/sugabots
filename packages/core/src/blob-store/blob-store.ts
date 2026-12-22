export * as BlobStore from "./blob-store.ts";

import type { R2Bucket } from "@cloudflare/workers-types";
import { type DomainError, userText } from "@sugabots/errors";
import { Context, Effect, ErrorReporter, Layer, Schema, Stream } from "effect";
import { Ids } from "../ids/ids.ts";
import { processLayer, Tier } from "../tiers.ts";
import { fromDisk } from "./implementations/disk.ts";
import { inMemory } from "./implementations/memory.ts";
import { fromR2 } from "./implementations/r2.ts";

/**
 * Bytes kept under path-like keys, such as `chats/<chatId>/files/<fileId>`,
 * for any feature that stores files. The store knows nothing of who owns a
 * blob: each feature keeps its own records, points at blobs by key, and
 * deletes its blobs itself when what owns them goes, usually with
 * `deletePrefix`.
 *
 * Bytes go in and come out as streams, so a store holds only part of a blob
 * in memory at once. A caller with the bytes in hand passes
 * `Stream.succeed(bytes)`.
 *
 * Every method fails with a `Failure`: `Unavailable` when the store cannot be
 * reached for now, which trying again later may fix, or `Rejected` when it
 * refuses until someone changes its configuration. Every method is safe to
 * try again: `put` replaces, and removing what is already gone does nothing.
 */
export interface Interface {
	/**
	 * Stores `content` under `key`, replacing whatever was there, and returns
	 * its size in bytes. The new blob appears whole once its last byte is
	 * stored: until then, and for good if `put` fails, `get` finds what was
	 * there before. Fails with `TooLarge`, storing nothing, when the content is
	 * over `MAX_SIZE` bytes, and with whatever `content.stream` fails with.
	 */
	readonly put: <E>(
		key: Key,
		content: Content<E>,
	) => Effect.Effect<{ size: number }, E | TooLarge | Failure>;
	/**
	 * What is stored under `key`. Fails with `NotFound` if nothing is. The
	 * stream yields the blob as it was when `get` succeeded, even if it is
	 * replaced or deleted while it is read.
	 */
	readonly get: (key: Key) => Effect.Effect<Blob, NotFound | Failure>;
	/** Removes what is stored under `key`, if anything is. */
	readonly delete: (key: Key) => Effect.Effect<void, Failure>;
	/**
	 * Every blob under `prefix`, at any depth, ordered by key. `chats/a`
	 * covers `chats/a/files/1` but not `chats/ab`, nor the blob stored under
	 * `chats/a` itself.
	 */
	readonly list: (prefix: Key) => Effect.Effect<readonly Entry[], Failure>;
	/** Removes every blob under `prefix`, matched as `list` matches it. */
	readonly deletePrefix: (prefix: Key) => Effect.Effect<void, Failure>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/BlobStore") {
	declare readonly [Tier]: "process";
}

/** Blobs as objects in a private R2 bucket, for the hosted product. */
export const r2Layer = (bucket: R2Bucket) => processLayer(Layer.succeed(Service, fromR2(bucket)));

/**
 * Blobs as files in the directory that a standalone workerd's writable `disk`
 * service serves, reached through its binding.
 */
export interface Disk {
	fetch(url: string, init?: RequestInit): Promise<Response>;
}

export const diskLayer = (directory: Disk) =>
	processLayer(
		Layer.effect(
			Service,
			Effect.map(Ids.Service, (ids) => fromDisk(directory, ids)),
		),
	).pipe(Layer.provide(Ids.layer));

/** Blobs in memory, for tests. Each build of the layer starts empty. */
export const testLayer = processLayer(Layer.sync(Service, inMemory));

/** The largest blob a store keeps, in bytes. */
export const MAX_SIZE = 100 * 1024 * 1024;

/** A blob's path, made by `key`. */
export type Key = string & { readonly [keyBrand]: true };

declare const keyBrand: unique symbol;

/** What `put` stores: bytes from a stream that fails with `E`. */
export interface Content<E = never> {
	stream: Stream.Stream<Uint8Array, E>;
	/** A media type, such as `text/plain; charset=utf-8`. */
	contentType: string;
}

/** What `get` reads back. */
interface Blob {
	stream: Stream.Stream<Uint8Array, NotFound | Failure>;
	contentType: string;
	/** In bytes. */
	size: number;
}

/** A blob `list` found. */
export interface Entry {
	key: Key;
	contentType: string;
	/** In bytes. */
	size: number;
}

const PROVIDERS = ["r2", "disk"] as const;
const blobOperation = Schema.Literals([
	"put",
	"get",
	"delete",
	"list",
	"deletePrefix",
] satisfies (keyof Interface)[]);
const blobProvider = Schema.Literals(PROVIDERS);

/** Nothing is stored under `key`. */
export class NotFound
	extends Schema.TaggedError<NotFound>()("BlobNotFound", {
		key: Schema.declare<Key>(
			(value): value is Key => typeof value === "string" && value.split("/").every(Boolean),
		),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `No blob is stored at ${this.key}`;
	}
	get userMessage() {
		return userText`The stored file is missing.`;
	}
}

/** The content is over `maxSize` bytes, the most that is kept. */
export class TooLarge
	extends Schema.TaggedError<TooLarge>()("BlobTooLarge", { maxSize: Schema.Number })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `Blob exceeds ${this.maxSize} bytes`;
	}
	get userMessage() {
		return userText`The file is larger than ${this.maxSize} bytes and wasn't saved.`;
	}
}

/**
 * The store could not be reached, such as over a dropped connection or when
 * throttled; trying again later may succeed. `operation` may still have
 * happened, wholly or in part: a `put` whose reply was lost, or a
 * `deletePrefix` that failed partway.
 */
export class Unavailable
	extends Schema.TaggedError<Unavailable>()("BlobStoreUnavailable", {
		operation: blobOperation,
		provider: blobProvider,
		cause: Schema.Defect(),
	})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override get message() {
		return `The ${this.provider} blob store could not ${this.operation}`;
	}
	get userMessage() {
		return userText`File storage is temporarily unavailable. Try again shortly.`;
	}
}

/**
 * The store refused `operation` and will go on refusing it until someone
 * changes its configuration, such as without permission to its bucket, with
 * the bucket missing, or over its quota. Trying again does not help, so a
 * caller gives up on what needed the store and reports it.
 */
export class Rejected
	extends Schema.TaggedError<Rejected>()("BlobStoreRejected", {
		operation: blobOperation,
		provider: blobProvider,
		cause: Schema.Defect(),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override get message() {
		return `The ${this.provider} blob store refused ${this.operation}`;
	}
	get userMessage() {
		return userText`File storage refused the request. Ask whoever runs Sugabots to check its storage settings.`;
	}
}

/** How any method can fail other than with `NotFound`. */
export type Failure = Unavailable | Rejected;

/**
 * The key naming `segments` as a path. A segment must be non-empty, contain no
 * `/` and be neither `.` nor `..`, so that a prefix cannot reach into a
 * neighbour's path, even in a store that resolves keys as file paths; one that
 * breaks this is a bug in the caller, and throws.
 */
export function key(...segments: [string, ...string[]]): Key {
	const invalid = segments.find(
		(segment) => segment === "" || segment.includes("/") || segment === "." || segment === "..",
	);
	if (invalid !== undefined) {
		throw new Error(`Invalid blob key segment ${JSON.stringify(invalid)} in ${segments.join("/")}`);
	}
	return segments.join("/") as Key;
}

/**
 * `stream`, failing with `TooLarge` as soon as it passes `maxSize` bytes, so a
 * reader holds no more than that.
 */
export function atMost<E>(
	stream: Stream.Stream<Uint8Array, E>,
	maxSize: number,
): Stream.Stream<Uint8Array, E | TooLarge> {
	return stream.pipe(
		Stream.mapAccumEffect(
			() => 0,
			(size, chunk: Uint8Array) => {
				const total = size + chunk.byteLength;
				return total > maxSize
					? Effect.fail(new TooLarge({ maxSize }))
					: Effect.succeed([total, [chunk]] as const);
			},
		),
	);
}
