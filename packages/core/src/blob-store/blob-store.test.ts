import { type ChildProcess, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Fetcher, R2Bucket } from "@cloudflare/workers-types";
import { Cause, Effect, Exit, type Layer, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BlobStore } from "./blob-store.ts";

/** Resolves packages the workspace root depends on: workerd, and wrangler's miniflare. */
const rootRequire = createRequire(new URL("../../../../package.json", import.meta.url));

/** Runs `effect`, rejecting with its failure itself rather than Effect's wrapper. */
async function run<A, E>(effect: Effect.Effect<A, E>): Promise<A> {
	const exit = await Effect.runPromiseExit(effect);
	if (Exit.isSuccess(exit)) return exit.value;
	throw Cause.squash(exit.cause);
}

function storeIn(layer: Layer.Layer<BlobStore.Service>) {
	const blobs = Effect.runSync(Effect.provide(Effect.service(BlobStore.Service), layer));
	return {
		put: <E>(key: BlobStore.Key, content: BlobStore.Content<E>) => run(blobs.put(key, content)),
		get: (key: BlobStore.Key) => run(blobs.get(key)),
		delete: (key: BlobStore.Key) => run(blobs.delete(key)),
		list: (prefix: BlobStore.Key) => run(blobs.list(prefix)),
		deletePrefix: (prefix: BlobStore.Key) => run(blobs.deletePrefix(prefix)),
	};
}

type Store = ReturnType<typeof storeIn>;

async function freePort(): Promise<number> {
	const server = createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	await new Promise((resolve) => server.close(resolve));
	if (typeof address !== "object" || address === null) throw new Error("No port was free");
	return address.port;
}

/**
 * A standalone workerd serving `root` as a writable disk service on a local
 * socket, and a binding that reaches it, as a worker's binding would.
 */
async function startDiskService(root: string) {
	const port = await freePort();
	const config = join(root, "..", "workerd.capnp");
	await writeFile(
		config,
		`using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "disk", disk = (path = ${JSON.stringify(root)}, writable = true))],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "disk")],
);`,
	);
	const workerd: ChildProcess = spawn(rootRequire("workerd").default, ["serve", config], {
		stdio: "ignore",
	});
	const origin = `http://127.0.0.1:${port}`;
	for (let attempt = 0; ; attempt++) {
		try {
			await fetch(`${origin}/`);
			break;
		} catch (error) {
			if (attempt > 100) throw error;
			await new Promise((resolve) => setTimeout(resolve, 50));
		}
	}
	const binding = {
		fetch: (input: string, init?: RequestInit) => {
			const url = new URL(input);
			return fetch(`${origin}${url.pathname}${url.search}`, init);
		},
	} as unknown as Fetcher;
	return { binding, stop: () => workerd.kill() };
}

interface Implementation {
	name: string;
	open: () => Promise<{ blobs: Store; close: () => Promise<void> }>;
}

const implementations: Implementation[] = [
	{
		name: "memory",
		open: async () => ({ blobs: storeIn(BlobStore.testLayer), close: async () => {} }),
	},
	{
		name: "workerd's disk service",
		open: async () => {
			const parent = await mkdtemp(join(tmpdir(), "blob-store-"));
			const root = join(parent, "blobs");
			await mkdir(root);
			const disk = await startDiskService(root);
			return {
				blobs: storeIn(BlobStore.diskLayer(disk.binding)),
				close: async () => {
					disk.stop();
					await rm(parent, { recursive: true, force: true });
				},
			};
		},
	},
	{
		name: "R2, as Miniflare runs it",
		open: async () => {
			const { Miniflare, convertV4MiniflareOptions } = createRequire(
				rootRequire.resolve("wrangler/package.json"),
			)("miniflare");
			const miniflare = new Miniflare(
				convertV4MiniflareOptions({
					modules: true,
					script: "export default { fetch: () => new Response() }",
					r2Buckets: ["BLOBS"],
				}),
			);
			const bucket = (await miniflare.getR2Bucket("BLOBS")) as R2Bucket;
			return {
				blobs: storeIn(BlobStore.r2Layer(bucket)),
				close: () => miniflare.dispose(),
			};
		},
	},
];

describe.for(implementations)("blob store, on $name", ({ open }) => {
	let blobs: Store;
	let close: () => Promise<void>;

	beforeAll(async () => {
		({ blobs, close } = await open());
	}, 30_000);
	afterAll(() => close());

	/** A folder name no other case writes under. */
	const aFolder = () => crypto.randomUUID();
	const text = (value: string): BlobStore.Content => ({
		stream: Stream.succeed(new TextEncoder().encode(value)),
		contentType: "text/plain; charset=utf-8",
	});
	const bytesOf = async (key: BlobStore.Key) => {
		const { stream } = await blobs.get(key);
		return Buffer.concat(await run(Stream.runCollect(stream)));
	};

	it("reads back what was put, with its size in bytes", async () => {
		const key = BlobStore.key("tests", aFolder(), "notes.md");

		const put = await blobs.put(key, text("héllo"));
		const found = await blobs.get(key);

		expect(put).toEqual({ size: 6 });
		expect(found).toMatchObject({ contentType: "text/plain; charset=utf-8", size: 6 });
		expect((await bytesOf(key)).toString("utf8")).toBe("héllo");
	});

	it("reads back a large blob put in uneven chunks", async () => {
		const key = BlobStore.key("tests", aFolder(), "large.bin");
		const bytes = Buffer.alloc(17 * 1024 * 1024 + 1, 0);
		for (let index = 0; index < bytes.length; index += 4096) bytes[index] = index % 251;
		const chunks = [
			bytes.subarray(0, 1000),
			bytes.subarray(1000, 9_000_000),
			bytes.subarray(9_000_000),
		];

		const put = await blobs.put(key, {
			stream: Stream.fromIterable(chunks),
			contentType: "application/zip",
		});

		expect(put).toEqual({ size: bytes.length });
		expect(await blobs.get(key)).toMatchObject({
			contentType: "application/zip",
			size: bytes.length,
		});
		expect((await bytesOf(key)).equals(bytes)).toBe(true);
	}, 30_000);

	it("reads back an empty blob", async () => {
		const key = BlobStore.key("tests", aFolder(), "empty");

		await blobs.put(key, text(""));

		expect(await blobs.get(key)).toMatchObject({ size: 0 });
		expect(await bytesOf(key)).toHaveLength(0);
	});

	it("replaces what was under the key, media type and all", async () => {
		const key = BlobStore.key("tests", aFolder(), "notes.md");

		await blobs.put(key, text("first"));
		await blobs.put(key, {
			stream: Stream.succeed(new Uint8Array([1, 2])),
			contentType: "image/png",
		});

		expect(await blobs.get(key)).toMatchObject({ contentType: "image/png", size: 2 });
		expect([...(await bytesOf(key))]).toEqual([1, 2]);
	});

	it("keeps what was there when a put's stream fails part-way", async () => {
		const key = BlobStore.key("tests", aFolder(), "notes.md");
		await blobs.put(key, text("kept"));
		const failure = new Error("The upload broke");

		const put = blobs.put(key, {
			stream: Stream.concat(Stream.succeed(Buffer.alloc(9 * 1024 * 1024, 1)), Stream.fail(failure)),
			contentType: "application/zip",
		});

		await expect(put).rejects.toBe(failure);
		expect(await blobs.get(key)).toMatchObject({
			contentType: "text/plain; charset=utf-8",
			size: 4,
		});
		expect((await bytesOf(key)).toString("utf8")).toBe("kept");
	}, 30_000);

	it("stores nothing when a put's stream fails before any bytes", async () => {
		const key = BlobStore.key("tests", aFolder(), "never");
		const failure = new Error("The upload broke");

		await expect(
			blobs.put(key, { stream: Stream.fail(failure), contentType: "text/plain" }),
		).rejects.toBe(failure);
		await expect(blobs.get(key)).rejects.toBeInstanceOf(BlobStore.NotFound);
	});

	it("streams the blob as it was when read began, though it is replaced meanwhile", async () => {
		const key = BlobStore.key("tests", aFolder(), "notes.md");
		const original = Buffer.alloc(1024 * 1024, 7);
		await blobs.put(key, { stream: Stream.succeed(original), contentType: "application/zip" });

		const { stream } = await blobs.get(key);
		await blobs.put(key, text("short"));
		const read = Buffer.concat(await run(Stream.runCollect(stream)));

		expect(read.equals(original)).toBe(true);
	});

	it("finds nothing under a key never put or since deleted", async () => {
		const key = BlobStore.key("tests", aFolder(), "gone");
		await blobs.put(key, text("brief"));

		await blobs.delete(key);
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
		// Matched by the prefix if its `_` were taken as a wildcard.
		const wildcard = BlobStore.key("tests", folder.replace("_", "z"), "a");
		for (const key of [deep, near, extended, wildcard]) await blobs.put(key, text(key));

		expect(await blobs.list(prefix)).toEqual([
			{ key: near, contentType: "text/plain; charset=utf-8", size: near.length },
			{ key: deep, contentType: "text/plain; charset=utf-8", size: deep.length },
		]);

		await blobs.deletePrefix(prefix);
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

	it("keeps a blob and the blobs beneath its key apart, whatever their names", async () => {
		const folder = aFolder();
		const parent = BlobStore.key("tests", folder);
		const child = BlobStore.key("tests", folder, "@blob");
		const children = [
			child,
			BlobStore.key("tests", folder, ".hidden"),
			BlobStore.key("tests", folder, "a%2Fb ü"),
		];
		await blobs.put(parent, text("parent"));
		for (const key of children) await blobs.put(key, text("child"));

		expect((await blobs.list(parent)).map(({ key }) => key)).toEqual([...children].sort());
		await blobs.deletePrefix(parent);
		await expect(blobs.get(parent)).resolves.toBeDefined();
		for (const key of children) {
			await expect(blobs.get(key)).rejects.toBeInstanceOf(BlobStore.NotFound);
		}

		await blobs.put(child, text("child"));
		await blobs.delete(parent);
		await expect(blobs.get(parent)).rejects.toBeInstanceOf(BlobStore.NotFound);
		expect(await blobs.list(parent)).toEqual([
			{ key: child, contentType: "text/plain; charset=utf-8", size: 5 },
		]);
	});
});

describe("a blob store on workerd's disk service", () => {
	it("leaves no folder behind once a prefix's blobs are deleted", async () => {
		const parent = await mkdtemp(join(tmpdir(), "blob-store-"));
		const root = join(parent, "blobs");
		await mkdir(root);
		const disk = await startDiskService(root);
		try {
			const blobs = storeIn(BlobStore.diskLayer(disk.binding));
			const prefix = BlobStore.key("chats", "a");
			await blobs.put(BlobStore.key("chats", "a", "files", "1"), {
				stream: Stream.succeed(new Uint8Array([1])),
				contentType: "application/octet-stream",
			});

			await blobs.deletePrefix(prefix);

			expect(await readdir(join(root, "chats"))).toEqual([]);
		} finally {
			disk.stop();
			await rm(parent, { recursive: true, force: true });
		}
	});

	it("is refused a write when the service is read-only", async () => {
		const binding = {
			fetch: async () => new Response("Method Not Allowed", { status: 405 }),
		} as unknown as Fetcher;
		const blobs = storeIn(BlobStore.diskLayer(binding));

		await expect(
			blobs.put(BlobStore.key("chats", "a"), {
				stream: Stream.succeed(new Uint8Array([1])),
				contentType: "application/octet-stream",
			}),
		).rejects.toBeInstanceOf(BlobStore.Rejected);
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
