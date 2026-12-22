import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import { type DomainError, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";

/**
 * A git bundle, read without git: the refs it says it carries, the pack that
 * carries them, and, from the pack, each commit's parents, by commit hashes
 * worked out from the commits themselves.
 *
 * Every commit in the pack is hashed as git hashes it, so a commit is in
 * `parents` only if an object with exactly that hash is in the pack: whoever
 * changed the bundle on its way here can't make another commit pass for the
 * one a ref names, or for one in its history. Trees and blobs are inflated to
 * find where each object ends, but not hashed: the server checks them when it
 * takes the pack. The pack's own checksum is checked too, so a bundle cut
 * short is refused rather than half-read.
 *
 * Reading takes memory near the bundle's size plus its largest object, as
 * {@link MAX_OBJECT_BYTES} and {@link MAX_OBJECTS} bound them, so a bundle
 * that would take more is refused instead of read.
 */
export interface Bundle {
	/** Each ref the bundle names, to the object it says the ref points at. */
	readonly refs: ReadonlyMap<string, string>;
	/** The pack, as the bundle carries it, header and checksum included. */
	readonly pack: Uint8Array;
	/** Each commit in the pack, by its hash, to its parents' hashes. */
	readonly parents: ReadonlyMap<string, readonly string[]>;
}

/** Why a bundle can't be read. */
export class UnreadableBundle
	extends Schema.TaggedError<UnreadableBundle>()("UnreadableBundle", { reason: Schema.String })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override get message() {
		return this.reason;
	}
	get userMessage() {
		return userText`The computer's git bundle couldn't be read.`;
	}
}

/**
 * The largest object, once inflated, a bundle may carry. Inflating one takes
 * about twice its size on top of the bundle, which has to fit in a Worker's
 * memory beside everything else the request holds.
 */
export const MAX_OBJECT_BYTES = 16 * 1024 * 1024;

/**
 * The most objects a bundle's pack may carry. Reading one keeps 15 bytes per
 * object; a pack within the push tool's size limit holds far fewer.
 */
export const MAX_OBJECTS = 1_000_000;

/**
 * Reads `bytes` as a bundle of git's version 2 or 3 format, with SHA-1
 * object names. Refuses one that names prerequisites or a filter: its pack
 * leaves out objects it expects the reader to have, and a push from it would
 * too.
 */
export function readBundle(bytes: Uint8Array): Bundle {
	const { refs, packStart } = readHeader(bytes);
	const pack = bytes.subarray(packStart);
	return { refs, pack, parents: commitParents(pack) };
}

/** Whether `ancestor` is `commit` or in its history, as `parents` records it. */
export function isAncestor(
	parents: ReadonlyMap<string, readonly string[]>,
	ancestor: string,
	commit: string,
): boolean {
	const seen = new Set<string>();
	const queue = [commit];
	for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
		if (next === ancestor) return true;
		if (seen.has(next)) continue;
		seen.add(next);
		for (const parent of parents.get(next) ?? []) queue.push(parent);
	}
	return false;
}

const BUNDLE_SIGNATURES = ["# v2 git bundle", "# v3 git bundle"];
const OBJECT_NAME = /^[0-9a-f]{40}$/;
const NEWLINE = 0x0a;
/** More header lines than a push's bundle, which names one ref, ever has. */
const MAX_HEADER_LINES = 1_000;

function readHeader(bytes: Uint8Array) {
	const refs = new Map<string, string>();
	const decoder = new TextDecoder();
	let position = 0;
	let lines = 0;
	const nextLine = () => {
		if (++lines > MAX_HEADER_LINES) {
			throw new UnreadableBundle({ reason: "The bundle names more refs than a push carries" });
		}
		const end = bytes.indexOf(NEWLINE, position);
		if (end === -1) throw new UnreadableBundle({ reason: "The bundle ends inside its header" });
		const line = decoder.decode(bytes.subarray(position, end));
		position = end + 1;
		return line;
	};

	if (!BUNDLE_SIGNATURES.includes(nextLine()))
		throw new UnreadableBundle({ reason: "It isn't a git bundle" });
	for (let line = nextLine(); line !== ""; line = nextLine()) {
		if (line.startsWith("@object-format=") && line !== "@object-format=sha1") {
			throw new UnreadableBundle({ reason: `The bundle uses ${line.slice(1)}, not SHA-1` });
		}
		if (line.startsWith("@filter=") || line.startsWith("-")) {
			throw new UnreadableBundle({
				reason: "The bundle leaves out objects it expects to be there already",
			});
		}
		if (line.startsWith("@")) continue;
		const name = line.slice(0, 40);
		const ref = line.slice(41);
		if (!OBJECT_NAME.test(name) || line[40] !== " " || ref === "") {
			throw new UnreadableBundle({
				reason: `The bundle's header has a line git doesn't write: ${line.slice(0, 200)}`,
			});
		}
		refs.set(ref, name);
	}
	return { refs, packStart: position };
}

const OBJECT_TYPES = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" } as const;
type ObjectTypeNumber = keyof typeof OBJECT_TYPES;
const COMMIT: ObjectTypeNumber = 1;
const OFFSET_DELTA = 6;
const REFERENCE_DELTA = 7;
const CHECKSUM_BYTES = 20;
const PACK_HEADER_BYTES = 12;
/** An entry's header byte and the smallest zlib stream: its own header, one byte, and a checksum. */
const MIN_ENTRY_BYTES = 8;
/** The longest chain of deltas `git pack-objects` writes. */
const MAX_DELTA_DEPTH = 4095;
const NO_ENTRY = -1;

/** One entry's header in the pack: what it is, how big, and where its compressed content starts. */
interface EntryHeader {
	readonly typeNumber: number;
	/** Its size once inflated: the object's, or the delta's for a delta. */
	readonly size: number;
	readonly dataAt: number;
	/** For a delta, where in the pack its base's entry starts. */
	readonly baseOffset?: number;
}

/**
 * The parents of every commit in `pack`.
 *
 * The first pass inflates every entry to find where the next starts, hashes
 * each whole commit, and notes, in arrays of a few bytes per entry, which
 * deltas change a commit. The second walks each whole commit's chain of
 * deltas depth first, inflating them again, so only the commits on the
 * current chain are held at once, and no more than {@link MAX_OBJECT_BYTES}
 * of them.
 */
function commitParents(pack: Uint8Array): Map<string, readonly string[]> {
	const parents = new Map<string, readonly string[]>();
	const record = (data: Uint8Array) => {
		parents.set(objectName(OBJECT_TYPES[COMMIT], data), parentsOf(data));
	};

	const end = checkedPackEnd(pack);
	const count = new DataView(pack.buffer, pack.byteOffset, pack.byteLength).getUint32(8);
	if (count > MAX_OBJECTS) {
		throw new UnreadableBundle({
			reason: `The bundle's pack has more than ${MAX_OBJECTS} objects`,
		});
	}
	if (count * MIN_ENTRY_BYTES > end - PACK_HEADER_BYTES) {
		throw new UnreadableBundle({ reason: "The bundle's pack is cut short" });
	}

	const offsets = new Uint32Array(count);
	/** Each entry's object type; a delta's is its base's. */
	const types = new Uint8Array(count);
	/** The changes to each commit: its first delta, and each delta's next sibling. */
	const firstDelta = new Int32Array(count).fill(NO_ENTRY);
	const nextDelta = new Int32Array(count).fill(NO_ENTRY);
	const depths = new Uint16Array(count);

	let position = PACK_HEADER_BYTES;
	for (let index = 0; index < count; index++) {
		offsets[index] = position;
		const header = readEntryHeader(pack, position, end);
		const { data, consumed } = inflateEntry(pack, header, end);
		position = header.dataAt + consumed;
		if (header.baseOffset === undefined) {
			types[index] = header.typeNumber;
			if (header.typeNumber === COMMIT) record(data);
			continue;
		}
		const base = entryAt(offsets, index, header.baseOffset);
		types[index] = types[base] as number;
		depths[index] = (depths[base] as number) + 1;
		if ((depths[index] as number) > MAX_DELTA_DEPTH) {
			throw new UnreadableBundle({
				reason: "The bundle's pack has a longer chain of changes than git writes",
			});
		}
		if (types[index] !== COMMIT) continue;
		nextDelta[index] = firstDelta[base] as number;
		firstDelta[base] = index;
	}
	if (position !== end)
		throw new UnreadableBundle({ reason: "The bundle's pack has more than it lists" });

	for (let root = 0; root < count; root++) {
		if (firstDelta[root] === NO_ENTRY || depths[root] !== 0) continue;
		const rootHeader = readEntryHeader(pack, offsets[root] as number, end);
		const rootData = inflateEntry(pack, rootHeader, end).data;
		const stack = [{ data: rootData, next: firstDelta[root] as number }];
		let held = rootData.length;
		while (stack.length > 0) {
			const top = stack.at(-1) as (typeof stack)[number];
			if (top.next === NO_ENTRY) {
				held -= top.data.length;
				stack.pop();
				continue;
			}
			const delta = top.next;
			top.next = nextDelta[delta] as number;
			const header = readEntryHeader(pack, offsets[delta] as number, end);
			const data = applyDelta(top.data, inflateEntry(pack, header, end).data);
			record(data);
			if (firstDelta[delta] === NO_ENTRY) continue;
			held += data.length;
			if (held > MAX_OBJECT_BYTES) {
				throw new UnreadableBundle({
					reason: "The bundle's pack has a chain of commits too large to read",
				});
			}
			stack.push({ data, next: firstDelta[delta] as number });
		}
	}
	return parents;
}

/** Where the pack's entries end, once its header and checksum are found sound. */
function checkedPackEnd(pack: Uint8Array): number {
	if (pack.length < PACK_HEADER_BYTES + CHECKSUM_BYTES) {
		throw new UnreadableBundle({ reason: "The bundle's pack is cut short" });
	}
	if (pack.length > 0xffffffff) {
		throw new UnreadableBundle({ reason: "The bundle's pack is larger than 4 GiB" });
	}
	const signature = new TextDecoder().decode(pack.subarray(0, 4));
	const version = new DataView(pack.buffer, pack.byteOffset, pack.byteLength).getUint32(4);
	if (signature !== "PACK" || (version !== 2 && version !== 3)) {
		throw new UnreadableBundle({ reason: "The bundle doesn't carry a pack git can read" });
	}
	const end = pack.length - CHECKSUM_BYTES;
	const checksum = createHash("sha1").update(pack.subarray(0, end)).digest();
	if (!checksum.equals(pack.subarray(end))) {
		throw new UnreadableBundle({ reason: "The bundle's pack doesn't match its checksum" });
	}
	return end;
}

/** The entry among the first `before` whose header starts at `offset`. */
function entryAt(offsets: Uint32Array, before: number, offset: number): number {
	let low = 0;
	let high = before - 1;
	while (low <= high) {
		const middle = (low + high) >>> 1;
		const at = offsets[middle] as number;
		if (at === offset) return middle;
		if (at < offset) low = middle + 1;
		else high = middle - 1;
	}
	throw new UnreadableBundle({ reason: "The pack has changes to an object it doesn't carry" });
}

function readEntryHeader(pack: Uint8Array, offset: number, end: number): EntryHeader {
	let position = offset;
	const next = () => {
		if (position >= end) throw new UnreadableBundle({ reason: "The bundle's pack is cut short" });
		return pack[position++] as number;
	};
	let byte = next();
	const typeNumber = (byte >> 4) & 0x07;
	let size = byte & 0x0f;
	for (let shift = 4; byte & 0x80; shift += 7) {
		byte = next();
		size += (byte & 0x7f) * 2 ** shift;
		if (size > MAX_OBJECT_BYTES) throw objectTooLarge();
	}
	if (size > MAX_OBJECT_BYTES) throw objectTooLarge();

	if (typeNumber === REFERENCE_DELTA) {
		throw new UnreadableBundle({
			reason:
				"The bundle's pack names an object's base by its hash, which git bundle doesn't write",
		});
	}
	if (typeNumber === OFFSET_DELTA) {
		byte = next();
		let distance = byte & 0x7f;
		while (byte & 0x80) {
			byte = next();
			distance = (distance + 1) * 128 + (byte & 0x7f);
			if (distance > offset) break;
		}
		if (distance <= 0 || distance > offset - PACK_HEADER_BYTES) {
			throw new UnreadableBundle({ reason: "The pack has changes to an object it doesn't carry" });
		}
		return { typeNumber, size, dataAt: position, baseOffset: offset - distance };
	}
	if (!(typeNumber in OBJECT_TYPES)) {
		throw new UnreadableBundle({ reason: `The pack has an object of unknown type ${typeNumber}` });
	}
	return { typeNumber, size, dataAt: position };
}

const objectTooLarge = () =>
	new UnreadableBundle({
		reason: `The bundle has an object larger than ${MAX_OBJECT_BYTES / 1024 / 1024} MiB`,
	});

/**
 * More bytes than zlib takes to compress `size` bytes: the input is cut to
 * this so inflating one object never hands zlib the rest of the pack.
 */
const compressedBound = (size: number) => size + Math.ceil(size / 1024) + 1024;

function inflateEntry(pack: Uint8Array, entry: EntryHeader, end: number) {
	const input = pack.subarray(
		entry.dataAt,
		Math.min(end, entry.dataAt + compressedBound(entry.size)),
	);
	let inflated: unknown;
	try {
		// With `info`, zlib says how much input the stream took: where the next object starts.
		// `maxOutputLength` stops a stream that inflates past its stated size from taking memory.
		inflated = inflateSync(input, { info: true, maxOutputLength: Math.max(entry.size, 1) });
	} catch (cause) {
		throw new UnreadableBundle({
			reason: `An object in the bundle's pack doesn't inflate to its size: ${String(cause)}`,
		});
	}
	if (!isInflatedWithInfo(inflated)) {
		throw new UnreadableBundle({ reason: "zlib didn't say how much of the pack it read" });
	}
	const { buffer, engine } = inflated;
	if (buffer.length !== entry.size) {
		throw new UnreadableBundle({ reason: "An object in the bundle's pack isn't the size it says" });
	}
	return { data: buffer, consumed: engine.bytesWritten };
}

/** What `inflateSync` answers with `info`, which Node's types leave out. */
function isInflatedWithInfo(
	value: unknown,
): value is { buffer: Uint8Array; engine: { bytesWritten: number } } {
	if (typeof value !== "object" || value === null) return false;
	const { buffer, engine } = value as { buffer?: unknown; engine?: { bytesWritten?: unknown } };
	return buffer instanceof Uint8Array && typeof engine?.bytesWritten === "number";
}

/** The object git's changes in `delta` make of `base`. */
function applyDelta(base: Uint8Array, delta: Uint8Array): Uint8Array {
	let position = 0;
	const next = () => {
		if (position >= delta.length) {
			throw new UnreadableBundle({ reason: "A delta in the bundle's pack is cut short" });
		}
		return delta[position++] as number;
	};
	const varint = () => {
		let value = 0;
		let byte: number;
		let shift = 0;
		do {
			byte = next();
			value += (byte & 0x7f) * 2 ** shift;
			shift += 7;
			if (value > MAX_OBJECT_BYTES) throw objectTooLarge();
		} while (byte & 0x80);
		return value;
	};
	if (varint() !== base.length) {
		throw new UnreadableBundle({ reason: "A delta in the bundle's pack is for another object" });
	}
	const result = new Uint8Array(varint());
	let written = 0;
	while (position < delta.length) {
		const instruction = next();
		if (instruction & 0x80) {
			let offset = 0;
			let size = 0;
			for (let bit = 0; bit < 4; bit++) {
				if (instruction & (1 << bit)) offset += next() * 2 ** (8 * bit);
			}
			for (let bit = 0; bit < 3; bit++) {
				if (instruction & (1 << (4 + bit))) size += next() * 2 ** (8 * bit);
			}
			if (size === 0) size = 0x10000;
			if (offset + size > base.length || written + size > result.length) {
				throw new UnreadableBundle({
					reason: "A delta in the bundle's pack copies past its object",
				});
			}
			result.set(base.subarray(offset, offset + size), written);
			written += size;
		} else if (instruction > 0) {
			if (position + instruction > delta.length || written + instruction > result.length) {
				throw new UnreadableBundle({
					reason: "A delta in the bundle's pack inserts past its object",
				});
			}
			result.set(delta.subarray(position, position + instruction), written);
			position += instruction;
			written += instruction;
		} else {
			throw new UnreadableBundle({
				reason: "A delta in the bundle's pack has an instruction git doesn't write",
			});
		}
	}
	if (written !== result.length) {
		throw new UnreadableBundle({
			reason: "A delta in the bundle's pack doesn't make an object of its size",
		});
	}
	return result;
}

/** The object's name: the SHA-1 of its type, size and content, as git hashes it. */
function objectName(type: string, data: Uint8Array): string {
	return createHash("sha1").update(`${type} ${data.length}\0`).update(data).digest("hex");
}

const PARENT_LINE = /^parent ([0-9a-f]{40})$/;

/** The commit's parents, from the `parent` lines of its header, which ends at its first blank line. */
function parentsOf(commit: Uint8Array): string[] {
	const headerEnd = Buffer.from(commit.buffer, commit.byteOffset, commit.byteLength).indexOf(
		"\n\n",
	);
	const header = new TextDecoder().decode(
		commit.subarray(0, headerEnd === -1 ? undefined : headerEnd),
	);
	return header.split("\n").flatMap((line) => PARENT_LINE.exec(line)?.[1] ?? []);
}
