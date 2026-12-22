import { inflateSync } from "node:zlib";

const WOFF_SIGNATURE = 0x774f4646;
const WOFF_HEADER_BYTES = 44;
const WOFF_TABLE_ENTRY_BYTES = 20;
const SFNT_HEADER_BYTES = 12;
const SFNT_TABLE_RECORD_BYTES = 16;

/**
 * The TrueType or OpenType font a WOFF 1.0 file packs, each table unpacked
 * where the WOFF compressed it, for a reader of plain fonts only, such as
 * resvg. Throws on bytes that are no WOFF.
 */
export function sfntOfWoff(woff: Uint8Array): Uint8Array {
	const view = new DataView(woff.buffer, woff.byteOffset, woff.byteLength);
	if (woff.byteLength < WOFF_HEADER_BYTES || view.getUint32(0) !== WOFF_SIGNATURE) {
		throw new Error("Not a WOFF 1.0 font");
	}
	const flavor = view.getUint32(4);
	const tableCount = view.getUint16(12);
	const tables = Array.from({ length: tableCount }, (_, index) => {
		const entry = WOFF_HEADER_BYTES + index * WOFF_TABLE_ENTRY_BYTES;
		const offset = view.getUint32(entry + 4);
		const packedLength = view.getUint32(entry + 8);
		const length = view.getUint32(entry + 12);
		const packed = woff.subarray(offset, offset + packedLength);
		const data = packedLength < length ? inflateSync(packed) : packed;
		if (data.byteLength !== length) throw new Error("A WOFF table unpacks to the wrong length");
		return { tag: view.getUint32(entry), checksum: view.getUint32(entry + 16), data };
	});

	const dataStart = SFNT_HEADER_BYTES + tableCount * SFNT_TABLE_RECORD_BYTES;
	const size = tables.reduce((end, { data }) => end + padded(data.byteLength), dataStart);
	const sfnt = new Uint8Array(size);
	const out = new DataView(sfnt.buffer);
	const power = 2 ** Math.floor(Math.log2(tableCount));
	out.setUint32(0, flavor);
	out.setUint16(4, tableCount);
	out.setUint16(6, power * SFNT_TABLE_RECORD_BYTES);
	out.setUint16(8, Math.log2(power));
	out.setUint16(10, (tableCount - power) * SFNT_TABLE_RECORD_BYTES);
	let at = dataStart;
	for (const [index, { tag, checksum, data }] of tables.entries()) {
		const record = SFNT_HEADER_BYTES + index * SFNT_TABLE_RECORD_BYTES;
		out.setUint32(record, tag);
		out.setUint32(record + 4, checksum);
		out.setUint32(record + 8, at);
		out.setUint32(record + 12, data.byteLength);
		sfnt.set(data, at);
		at += padded(data.byteLength);
	}
	return sfnt;
}

const padded = (length: number) => Math.ceil(length / 4) * 4;
