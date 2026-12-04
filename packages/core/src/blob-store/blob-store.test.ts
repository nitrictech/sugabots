import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem } from "@effect/platform-node";
import { eq } from "drizzle-orm";
import { ConfigProvider, Effect, Layer, ManagedRuntime, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { effectRunner } from "../database/database.ts";
import {
	closeDatabase,
	onDatabase,
	onPostgres,
	type Promised,
	promising,
	runOnPostgres,
} from "../database/testing.ts";
import { Ids } from "../ids/ids.ts";
import { BlobStore } from "./blob-store.ts";
import { fromFileSystem } from "./implementations/filesystem.ts";
import { blobFolderMove } from "./sql.ts";

/**
 * The filesystem blob store keeping blobs under `root`, made without the
 * database `BlobStore.make` reads the folders to move from at startup.
 */
function fileSystemRuntime(root: string) {
	return ManagedRuntime.make(
		Layer.effect(BlobStore.Service, fromFileSystem(root)).pipe(
			Layer.provide([NodeFileSystem.layer, Ids.layer]),
		),
	);
}

afterAll(closeDatabase);

interface Implementation {
	name: string;
	skip: boolean;
	open: () => Promise<{ blobs: Promised<BlobStore.Interface>; close: () => Promise<void> }>;
}

const implementations: Implementation[] = [
	{
		name: "Postgres",
		skip: !process.env.DATABASE_URL,
		open: async () => ({
			blobs: onPostgres(await runOnPostgres(Effect.service(BlobStore.Service))),
			// The file closes the database once every case has run.
			close: async () => {},
		}),
	},
	{
		name: "the filesystem",
		skip: false,
		open: async () => {
			const root = await mkdtemp(join(tmpdir(), "blob-store-"));
			const runtime = fileSystemRuntime(root);
			const run = effectRunner<BlobStore.Service>(runtime);
			return {
				blobs: promising(run)(await run(Effect.service(BlobStore.Service))),
				close: async () => {
					await runtime.dispose();
					await rm(root, { recursive: true, force: true });
				},
			};
		},
	},
];

describe.for(implementations.filter(({ skip }) => !skip))("blob store, on $name", ({ open }) => {
	let blobs: Promised<BlobStore.Interface>;
	let close: () => Promise<void>;

	beforeAll(async () => {
		({ blobs, close } = await open());
	});
	afterAll(() => close());

	/** A folder name no other case writes under. */
	const aFolder = () => crypto.randomUUID();
	const text = (value: string): BlobStore.Content => ({
		stream: Stream.succeed(new TextEncoder().encode(value)),
		contentType: "text/plain; charset=utf-8",
	});
	const bytesOf = async (key: BlobStore.Key) => {
		const { stream } = await blobs.get(key);
		const chunks = await Effect.runPromise(Stream.runCollect(stream));
		return Buffer.concat(chunks);
	};

	it("reads back what was put, with its size in bytes", async () => {
		const key = BlobStore.key("tests", aFolder(), "notes.md");

		const put = await blobs.put(key, text("héllo"));
		const found = await blobs.get(key);

		expect(put).toEqual({ size: 6 });
		expect(found).toMatchObject({ contentType: "text/plain; charset=utf-8", size: 6 });
		expect((await bytesOf(key)).toString("utf8")).toBe("héllo");
	});

	it("reads back a blob put in several chunks and read in several queries", async () => {
		const key = BlobStore.key("tests", aFolder(), "large.bin");
		const bytes = Buffer.alloc(9 * 1024 * 1024 + 1, 0);
		for (let index = 0; index < bytes.length; index += 4096) bytes[index] = index % 251;
		const chunks = [bytes.subarray(0, 1000), bytes.subarray(1000)];

		await blobs.put(key, { stream: Stream.fromIterable(chunks), contentType: "application/zip" });

		expect((await bytesOf(key)).equals(bytes)).toBe(true);
	});

	it("reads back an empty blob", async () => {
		const key = BlobStore.key("tests", aFolder(), "empty");

		await blobs.put(key, text(""));

		expect(await bytesOf(key)).toHaveLength(0);
	});

	it("replaces what was under the key", async () => {
		const key = BlobStore.key("tests", aFolder(), "notes.md");

		await blobs.put(key, text("first"));
		await blobs.put(key, {
			stream: Stream.succeed(new Uint8Array([1, 2])),
			contentType: "image/png",
		});

		expect(await blobs.get(key)).toMatchObject({ contentType: "image/png", size: 2 });
		expect([...(await bytesOf(key))]).toEqual([1, 2]);
	});

	it("streams only the shorter replacement to a read opened before its blob was replaced", async () => {
		const key = BlobStore.key("tests", aFolder(), "notes.md");
		await blobs.put(key, {
			stream: Stream.succeed(Buffer.alloc(9 * 1024 * 1024)),
			contentType: "application/zip",
		});

		const { stream } = await blobs.get(key);
		await blobs.put(key, text("short"));
		const chunks = await Effect.runPromise(Stream.runCollect(stream));

		expect(Buffer.concat(chunks).toString("utf8")).toBe("short");
	}, 10_000);

	it("finds nothing under a key never put or since deleted", async () => {
		const key = BlobStore.key("tests", aFolder(), "gone");
		await blobs.put(key, text("brief"));

		await blobs.delete(key);

		await expect(blobs.get(key)).rejects.toBeInstanceOf(BlobStore.NotFound);
		await expect(blobs.get(BlobStore.key("tests", aFolder(), "never"))).rejects.toBeInstanceOf(
			BlobStore.NotFound,
		);
	});

	it("lists and deletes a prefix's blobs at any depth, and no neighbour's", async () => {
		const folder = `${aFolder()}_x`;
		const prefix = BlobStore.key("tests", folder);
		const near = BlobStore.key("tests", folder, "a");
		const deep = BlobStore.key("tests", folder, "a", "b", "c");
		const extended = BlobStore.key("tests", `${folder}y`, "a");
		// Matched by the prefix if its `_` were left as a `LIKE` wildcard.
		const wildcard = BlobStore.key("tests", folder.replace("_", "z"), "a");
		for (const key of [deep, near, extended, wildcard]) await blobs.put(key, text(key));

		expect(await blobs.list(prefix)).toEqual([
			{ key: near, contentType: "text/plain; charset=utf-8", size: near.length },
			{ key: deep, contentType: "text/plain; charset=utf-8", size: deep.length },
		]);

		await blobs.deletePrefix(prefix);

		expect(await blobs.list(prefix)).toEqual([]);
		await expect(blobs.get(near)).rejects.toBeInstanceOf(BlobStore.NotFound);
		await expect(blobs.get(deep)).rejects.toBeInstanceOf(BlobStore.NotFound);
		await expect(blobs.get(extended)).resolves.toBeDefined();
		await expect(blobs.get(wildcard)).resolves.toBeDefined();
	});

	it("lists nothing under a prefix nothing was put under", async () => {
		expect(await blobs.list(BlobStore.key("tests", aFolder()))).toEqual([]);
	});

	it("keeps a blob and the blobs beneath its key apart", async () => {
		const folder = aFolder();
		const parent = BlobStore.key("tests", folder);
		const child = BlobStore.key("tests", folder, ".bytes");
		await blobs.put(parent, text("parent"));
		await blobs.put(child, text("child"));

		await blobs.deletePrefix(parent);
		await expect(blobs.get(parent)).resolves.toBeDefined();
		await expect(blobs.get(child)).rejects.toBeInstanceOf(BlobStore.NotFound);

		await blobs.put(child, text("child"));
		// Not the blob stored under the prefix itself, which is still there.
		expect(await blobs.list(parent)).toEqual([
			{ key: child, contentType: "text/plain; charset=utf-8", size: 5 },
		]);
		await blobs.delete(parent);
		await expect(blobs.get(parent)).rejects.toBeInstanceOf(BlobStore.NotFound);
		await expect(blobs.get(child)).resolves.toBeDefined();
	});
});

describe.skipIf(!process.env.DATABASE_URL)("a blob store starting", () => {
	const text = (value: string): BlobStore.Content => ({
		stream: Stream.succeed(new TextEncoder().encode(value)),
		contentType: "text/plain; charset=utf-8",
	});

	it.for(["postgres", "filesystem"] as const)(
		"moves the folders a migration moved before it serves them, on %s",
		async (provider) => {
			const root = await mkdtemp(join(tmpdir(), "blob-store-"));
			const env = { BLOB_STORE_PROVIDER: provider, BLOB_STORE_FILESYSTEM_ROOT: root };
			const start = async () =>
				promising(runOnPostgres)(
					await runOnPostgres(
						BlobStore.make.pipe(
							Effect.provide([
								NodeFileSystem.layer,
								ConfigProvider.layer(ConfigProvider.fromEnv({ env })),
							]),
						),
					),
				);
			const from = crypto.randomUUID();
			const to = crypto.randomUUID();
			const readText = async (blobs: Promised<BlobStore.Interface>, key: BlobStore.Key) => {
				const { stream } = await blobs.get(key);
				return Buffer.concat(await Effect.runPromise(Stream.runCollect(stream))).toString("utf8");
			};
			const before = await start();
			await before.put(BlobStore.key("chats", from, "files", "1"), text("moved"));
			await before.put(BlobStore.key("chats", to, "files", "2"), text("already there"));
			const [queued] = await onDatabase((db) =>
				db
					.insert(blobFolderMove)
					.values({
						fromPrefix: BlobStore.key("chats", from),
						toPrefix: BlobStore.key("chats", to),
					})
					.returning(),
			);

			const after = await start();

			expect(await readText(after, BlobStore.key("chats", to, "files", "1"))).toBe("moved");
			expect(await readText(after, BlobStore.key("chats", to, "files", "2"))).toBe("already there");
			await expect(after.get(BlobStore.key("chats", from, "files", "1"))).rejects.toBeInstanceOf(
				BlobStore.NotFound,
			);
			expect(
				await onDatabase((db) =>
					db
						.select()
						.from(blobFolderMove)
						.where(eq(blobFolderMove.id, queued?.id ?? "")),
				),
			).toEqual([]);
			await rm(root, { recursive: true, force: true });
		},
	);
});

describe("a blob store on the filesystem", () => {
	it("refuses to start when its directory can't be made", async () => {
		const parent = await mkdtemp(join(tmpdir(), "blob-store-"));
		const file = join(parent, "a-file");
		await writeFile(file, "");
		const runtime = fileSystemRuntime(join(file, "blobs"));

		await expect(
			effectRunner<BlobStore.Service>(runtime)(Effect.service(BlobStore.Service)),
		).rejects.toThrow("BLOB_STORE_FILESYSTEM_ROOT");

		await runtime.dispose();
		await rm(parent, { recursive: true, force: true });
	});
});

describe("a size limit on a stream", () => {
	it("fails once the stream passes it, and passes a stream within it", async () => {
		const chunks = [new Uint8Array(3), new Uint8Array(3)];
		const collect = (maxSize: number) =>
			Effect.runPromise(Stream.runCollect(BlobStore.atMost(Stream.fromIterable(chunks), maxSize)));

		await expect(collect(6)).resolves.toHaveLength(2);
		await expect(collect(5)).rejects.toEqual(new BlobStore.TooLarge({ maxSize: 5 }));
	});
});

describe("blob keys", () => {
	it("refuses a segment that would escape its place in the path", () => {
		expect(() => BlobStore.key("chats", "a/b")).toThrow();
		expect(() => BlobStore.key("chats", "")).toThrow();
		expect(() => BlobStore.key("chats", ".")).toThrow();
		expect(() => BlobStore.key("chats", "..")).toThrow();
	});
});
