import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MAX_OBJECT_BYTES, readBundle } from "./bundle.ts";

const COMMIT = 1;
const BLOB = 3;
const OFFSET_DELTA = 6;
const REFERENCE_DELTA = 7;

describe("reading a bundle", () => {
	let root: string;

	const git = (...args: string[]) =>
		execFileSync("git", args, {
			cwd: root,
			encoding: "utf8",
			env: {
				PATH: process.env.PATH,
				HOME: root,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_AUTHOR_NAME: "Bot",
				GIT_AUTHOR_EMAIL: "bot@example.com",
				GIT_COMMITTER_NAME: "Bot",
				GIT_COMMITTER_EMAIL: "bot@example.com",
			},
		}).trim();

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "sugabots-bundle-test-"));
		git("init", "--quiet");
	});

	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("reads the parents of commits the pack stores as changes to other commits", () => {
		// Long, nearly equal messages make git store commits as deltas; the files are too small to be.
		const message = Array.from({ length: 200 }, (_, line) => `Line ${line} of the message`);
		for (let commit = 0; commit < 12; commit++) {
			writeFileSync(join(root, "file"), `${commit}`);
			git("add", "file");
			git("commit", "--quiet", "-m", [`Commit ${commit}`, ...message].join("\n"));
		}
		git("bundle", "create", "--quiet", "push.bundle", "HEAD");
		const bundle = readBundle(new Uint8Array(readFileSync(join(root, "push.bundle"))));

		expect(entryTypes(bundle.pack)).toContain(OFFSET_DELTA);
		const expected = git("rev-list", "--parents", "HEAD")
			.split("\n")
			.map((line) => line.split(" "));
		expect([...bundle.parents].map(([commit, parents]) => [commit, ...parents]).sort()).toEqual(
			expected.sort(),
		);
	});

	it("refuses an object larger than it reads, without inflating it", () => {
		const pack = packOf([
			{ header: entryHeader(BLOB, MAX_OBJECT_BYTES + 1), data: deflateSync("") },
		]);

		expect(() => readBundle(bundleOf(pack))).toThrow("larger than");
	});

	it("refuses an object that inflates past the size it states", () => {
		const pack = packOf([{ header: entryHeader(BLOB, 4), data: deflateSync("x".repeat(100_000)) }]);

		expect(() => readBundle(bundleOf(pack))).toThrow("inflate");
	});

	it("refuses changes to an object that doesn't start where the pack says", () => {
		const commit = deflateSync("tree x\n\nmessage");
		const pack = packOf([
			{ header: entryHeader(COMMIT, 15), data: commit },
			{ header: [...entryHeader(OFFSET_DELTA, 4), 1], data: deflateSync("abcd") },
		]);

		expect(() => readBundle(bundleOf(pack))).toThrow("doesn't carry");
	});

	it("refuses a base named by hash, which git bundle doesn't write", () => {
		const pack = packOf([
			{
				header: [...entryHeader(REFERENCE_DELTA, 4), ...new Array(20).fill(0)],
				data: deflateSync("abcd"),
			},
		]);

		expect(() => readBundle(bundleOf(pack))).toThrow("by its hash");
	});
});

/** A pack entry's header: its type and inflated size, as git encodes them. */
function entryHeader(type: number, size: number): number[] {
	const bytes = [(type << 4) | (size & 0x0f)];
	for (let rest = Math.floor(size / 16); rest > 0; rest = Math.floor(rest / 128)) {
		bytes[bytes.length - 1] = (bytes.at(-1) as number) | 0x80;
		bytes.push(rest & 0x7f);
	}
	return bytes;
}

function packOf(entries: ReadonlyArray<{ header: readonly number[]; data: Uint8Array }>) {
	const header = Buffer.alloc(12);
	header.write("PACK");
	header.writeUInt32BE(2, 4);
	header.writeUInt32BE(entries.length, 8);
	const body = Buffer.concat([
		header,
		...entries.flatMap(({ header, data }) => [Buffer.from(header), data]),
	]);
	return Buffer.concat([body, createHash("sha1").update(body).digest()]);
}

function bundleOf(pack: Uint8Array) {
	const header = `# v2 git bundle\n${"a".repeat(40)} refs/sugabots/push\n\n`;
	return new Uint8Array(Buffer.concat([Buffer.from(header), pack]));
}

/** The type each entry in `pack` states in its header. */
function entryTypes(pack: Uint8Array): number[] {
	const types: number[] = [];
	let position = 12;
	for (let index = new DataView(pack.buffer, pack.byteOffset).getUint32(8); index > 0; index--) {
		let byte = pack[position++] as number;
		types.push((byte >> 4) & 0x07);
		while (byte & 0x80) byte = pack[position++] as number;
		if (types.at(-1) === OFFSET_DELTA) {
			do byte = pack[position++] as number;
			while (byte & 0x80);
		}
		const inflated = inflateSync(pack.subarray(position), { info: true });
		if (
			!("engine" in inflated) ||
			!(inflated.engine instanceof Object) ||
			!("bytesWritten" in inflated.engine) ||
			typeof inflated.engine.bytesWritten !== "number"
		)
			throw new Error("Missing byte count from zlib");
		position += inflated.engine.bytesWritten;
	}
	return types;
}
