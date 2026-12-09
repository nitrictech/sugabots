import { Schema } from "effect";
import { describe, expect, it } from "vitest";
import {
	ARTBOARD_GAP,
	type Artboard,
	boardFromText,
	EMPTY_BOARD,
	placeBesideArtboards,
	textOfBoard,
} from "./boards.ts";
import { filesContracts } from "./operations/files.ts";

const artboard = (place: Partial<Artboard>): Artboard => ({
	id: "0190a3a5-0000-7000-8000-000000000001",
	name: "Home",
	x: 0,
	y: 0,
	width: 1440,
	height: 900,
	revision: "a".repeat(64),
	...place,
});

describe("placeBesideArtboards", () => {
	it("puts the first artboard at the board's origin", () => {
		expect(placeBesideArtboards(EMPTY_BOARD, { width: 390, height: 844 })).toEqual({
			x: 0,
			y: 0,
			width: 390,
			height: 844,
		});
	});

	it("puts a new artboard to the right of every artboard, covering none", () => {
		const board = {
			notes: [],
			artboards: [
				artboard({ x: 0, y: 0, width: 1440 }),
				artboard({ id: "0190a3a5-0000-7000-8000-000000000002", x: 200, y: -300, width: 2000 }),
			],
		};
		expect(placeBesideArtboards(board, { width: 390, height: 844 })).toEqual({
			x: 2200 + ARTBOARD_GAP,
			y: -300,
			width: 390,
			height: 844,
		});
	});
});

describe("boardFromText", () => {
	it("reads boards written before sticky notes and design systems", () => {
		expect(boardFromText('{"artboards":[]}')).toEqual(EMPTY_BOARD);
	});
	it("reads back the board it was given as text", () => {
		const board = { notes: [], artboards: [artboard({})] };
		expect(boardFromText(textOfBoard(board))).toEqual(board);
	});

	it("refuses two artboards with one id", () => {
		const text = JSON.stringify({ notes: [], artboards: [artboard({}), artboard({ x: 2000 })] });
		expect(() => boardFromText(text)).toThrow("Each artboard needs an id of its own");
	});

	it("refuses an artboard too small to see", () => {
		const text = JSON.stringify({ notes: [], artboards: [artboard({ width: 10 })] });
		expect(() => boardFromText(text)).toThrow();
	});
});

describe("artboard_write input", () => {
	it("offers one object to model providers and checks the fields for adding or replacing an artboard", () => {
		const { input } = filesContracts["boards.write"];
		expect(Schema.toJsonSchemaDocument(input).schema.type).toBe("object");
		const { id, revision } = artboard({});
		const common = { fileId: id, html: "<!doctype html><title>Home</title>" };
		const accepts = Schema.is(input);
		expect(accepts({ ...common, name: "Home" })).toBe(true);
		expect(accepts({ ...common, artboardId: id, baseRevision: revision })).toBe(true);
		expect(accepts(common)).toBe(false);
		expect(accepts({ ...common, name: "Home", artboardId: id })).toBe(false);
		expect(accepts({ ...common, name: "Home", baseRevision: revision })).toBe(false);
	});
});
