import type { Node } from "@tiptap/pm/model";
import {
	linkInFile,
	listStartOf,
	piecesOfTextblock,
	RULE,
	TEXT,
	TINT,
	tableGridOf,
} from "./slide-design.ts";
import { type Laid, type Measure, type Pen, type Type, wrappedTextLines } from "./slide-layout.ts";

const MARGIN = 54;
const PARAGRAPH_GAP = 7;
const LINE_HEIGHT = 1.45;
const HEADING_SIZES = [24, 18, 15, 13, 12, 11];
const BODY: Type = {
	face: { family: "sans", weight: 400, italic: false },
	size: 11,
	tracking: 0,
	color: TEXT,
};

interface Column {
	width: number;
	height: number;
	type: Type;
	measure: Measure;
}

/** A line of prose, a picture, or a horizontal slice of a table row. */
type Line = Pick<Laid, "height" | "draw" | "baseline"> & {
	spaceBefore?: number;
	keepWithNext?: boolean;
};

export function drawDocumentPages(
	pdf: PDFKit.PDFDocument,
	document: Node,
	measure: Measure,
	pen: Pen,
) {
	const addPage = () => pdf.addPage({ size: "A4", margin: 0 });
	addPage();
	const column = {
		width: pdf.page.width - 2 * MARGIN,
		height: pdf.page.height - 2 * MARGIN,
		type: BODY,
		measure,
	};
	let y = MARGIN;
	const startPageIfNeeded = (height: number, spaceBefore: number) => {
		if (y === MARGIN || y + spaceBefore + height <= MARGIN + column.height) return;
		addPage();
		y = MARGIN;
	};
	for (const group of linesKeptTogether(linesOfBlocks(document, column))) {
		const spaceBefore = group[0]?.spaceBefore ?? 0;
		const height =
			group.reduce((sum, line) => sum + (line.spaceBefore ?? 0) + line.height, 0) - spaceBefore;
		if (height <= column.height) startPageIfNeeded(height, spaceBefore);
		for (const line of group) {
			startPageIfNeeded(line.height, line.spaceBefore ?? 0);
			if (y !== MARGIN) y += line.spaceBefore ?? 0;
			line.draw(pen, MARGIN, y);
			y += line.height;
		}
	}
}

function* linesKeptTogether(lines: readonly Line[]) {
	let group: Line[] = [];
	for (const line of lines) {
		group.push(line);
		if (line.keepWithNext) continue;
		yield group;
		group = [];
	}
	if (group.length) yield group;
}

function linesOfBlocks(parent: Node, column: Column, gap = PARAGRAPH_GAP): Line[] {
	return parent.children.flatMap((block, index) => {
		const lines = linesOfBlock(block, column);
		const first = lines[0];
		if (index > 0 && first) first.spaceBefore = gap;
		return lines;
	});
}

function linesOfBlock(block: Node, column: Column): Line[] {
	const { type, width } = column;
	switch (block.type.name) {
		case "heading": {
			const size = HEADING_SIZES[Number(block.attrs.level) - 1] ?? type.size;
			const heading = { ...type, size, face: { ...type.face, weight: 600 } };
			return textblockLines(block, { ...column, type: heading }).map((line) => ({
				...line,
				keepWithNext: true,
			}));
		}
		case "bulletList":
		case "orderedList":
			return listLines(block, column);
		case "table":
			return tableLines(block, column);
		case "blockquote": {
			const indent = Math.min(14, width / 4);
			return linesOfBlocks(block, { ...column, width: width - indent }).map((line) => ({
				...line,
				draw(pen, x, y) {
					pen.fill({ x, y, width: 2, height: line.height }, { color: RULE });
					line.draw(pen, x + indent, y);
				},
			}));
		}
		case "horizontalRule":
			return [
				{
					height: 1,
					baseline: undefined,
					draw: (pen, x, y) => pen.fill({ x, y, width, height: 1 }, { color: RULE }),
				},
			];
		case "codeBlock": {
			const code = { ...type, size: 10, face: { ...type.face, family: "mono" as const } };
			return textblockLines(block, { ...column, type: code });
		}
		default:
			return textblockLines(block, column);
	}
}

function textblockLines(block: Node, { width, height, type, measure }: Column): Line[] {
	const wrap = (nodes: readonly Node[]) =>
		wrappedTextLines(nodes, { type, lineHeight: LINE_HEIGHT }, measure, {
			width,
			align: "left",
			balanced: false,
		});
	const lines = piecesOfTextblock(block).flatMap((piece): Line[] => {
		if (piece.kind === "words") return wrap(piece.inline);
		const { src, alt, link }: Record<string, unknown> = piece.image.attrs;
		const natural = typeof src === "string" ? measure.imageSizeAt(src) : undefined;
		if (typeof src !== "string" || !natural)
			return typeof alt === "string" && alt ? wrap([block.type.schema.text(alt)]) : [];
		// The editor shows intrinsic image sizes in CSS pixels. PDF coordinates are points.
		const scale = Math.min(72 / 96, width / natural.width, height / natural.height);
		const size = { width: natural.width * scale, height: natural.height * scale };
		const url = linkInFile(link);
		return [
			{
				height: size.height,
				baseline: undefined,
				draw(pen, x, y) {
					const box = { x, y, ...size };
					pen.image(src, box, box, 0);
					if (url) pen.link(box, url);
				},
			},
		];
	});
	return lines.length
		? lines
		: [{ height: type.size * LINE_HEIGHT, baseline: undefined, draw() {} }];
}

function listLines(list: Node, column: Column): Line[] {
	const { type, measure } = column;
	const start = listStartOf(list);
	const numbered = list.type.name === "orderedList";
	const label = (index: number) => (numbered ? `${start + index}.` : "•");
	const indent = Math.min(
		column.width / 3,
		Math.max(
			18,
			measure.widthOf(type, label(0)),
			measure.widthOf(type, label(list.childCount - 1)),
		) + 4,
	);
	return list.children.flatMap((item, index) =>
		linesOfBlocks(item, { ...column, width: column.width - indent }, 3).map((line, at) => ({
			...line,
			draw(pen: Pen, x: number, y: number) {
				if (at === 0) {
					const marker = label(index);
					pen.text(
						type,
						marker,
						x + indent - measure.widthOf(type, marker) - 4,
						y + (line.baseline ?? type.size),
					);
				}
				line.draw(pen, x + indent, y);
			},
		})),
	);
}

const CELL_PADDING = 4;

function tableLines(table: Node, column: Column): Line[] {
	const grid = tableGridOf(table);
	const columnWidth = column.width / grid.columns;
	return grid.rows.flatMap((row) => {
		const cells = row.map(({ cell, column: start, span }) => {
			const header = cell.type.name === "tableHeader";
			const width = span * columnWidth;
			const inset = Math.min(CELL_PADDING, width / 6);
			const type = {
				...column.type,
				size: 10,
				face: { ...column.type.face, weight: header ? 600 : 400 },
			};
			const lines = linesOfBlocks(
				cell,
				{ ...column, type, width: width - 2 * inset, height: column.height - 2 * CELL_PADDING },
				3,
			);
			return { x: start * columnWidth, width, inset, header, lines };
		});
		const headers = cells.filter((cell) => cell.header);
		const slices: { line: Line; left: number }[][] = [];
		for (const cell of cells) {
			for (const [index, line] of cell.lines.entries()) {
				slices[index] ??= [];
				slices[index].push({ line, left: cell.x + cell.inset });
			}
		}
		return slices.map((across, index): Line => {
			const first = index === 0;
			const last = index === slices.length - 1;
			const top = first ? CELL_PADDING : 0;
			const height =
				top +
				across.reduce(
					(highest, { line }) => Math.max(highest, line.height + (line.spaceBefore ?? 0)),
					0,
				) +
				(last ? CELL_PADDING : 0);
			return {
				height,
				baseline: undefined,
				keepWithNext: !last || headers.length === cells.length,
				draw(pen, x, y) {
					for (const header of headers)
						pen.fill({ x: x + header.x, y, width: header.width, height }, { color: TINT });
					for (const { line, left } of across)
						line.draw(pen, x + left, y + top + (line.spaceBefore ?? 0));
					if (last)
						pen.fill({ x, y: y + height - 0.5, width: column.width, height: 0.5 }, { color: RULE });
				},
			};
		});
	});
}
