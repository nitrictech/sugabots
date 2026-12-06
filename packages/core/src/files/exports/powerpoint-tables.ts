import { PowerPointTablesTooLarge } from "@sugabots/contracts/errors/files";
import { bodyOf } from "@sugabots/contracts/live-slides";
import type { Node } from "@tiptap/pm/model";
import { Effect } from "effect";
import { tableGridOf } from "./slide-design.ts";

/**
 * The most cells a deck's tables may come to in its PowerPoint file, all of
 * them together. The file holds each table on its grid (`tableGridOf`), a
 * cell at every row and column: the empty ones filling out a short row and
 * the ones a merged cell covers as well as the ones holding something.
 * PptxGenJS builds every one of them, and its XML, as it writes the slide,
 * each costing the one worker that renders every export about 30 µs and
 * 10 KB of memory at its peak. So a few rows of cells merged across 1,000
 * columns each take it tens of seconds and most of a gigabyte, or make more
 * XML than one string can hold. This many cells write in about a second, and
 * are dozens of slides of large tables.
 */
export const MOST_POWERPOINT_TABLE_CELLS = 20_000;

/**
 * Fails with `PowerPointTablesTooLarge` when `deck`'s tables would come to
 * more than `MOST_POWERPOINT_TABLE_CELLS` cells in its PowerPoint file,
 * naming the table that takes them past, counting slide by slide and box by
 * box. It reads only the rows and cells the deck holds, never the grid's, so
 * it costs no more than reading the deck.
 */
export const requireTablesFitPowerPoint = (
	deck: Node,
): Effect.Effect<void, PowerPointTablesTooLarge> =>
	Effect.suspend(() => {
		let cells = 0;
		for (const [index, slide] of deck.children.entries()) {
			for (const table of powerPointTablesOn(slide)) {
				const rows = table.childCount;
				const { columns } = tableGridOf(table);
				cells += rows * columns;
				if (cells > MOST_POWERPOINT_TABLE_CELLS) {
					return Effect.fail(
						new PowerPointTablesTooLarge({
							slide: index + 1,
							rows,
							columns,
							maxCells: MOST_POWERPOINT_TABLE_CELLS,
						}),
					);
				}
			}
		}
		return Effect.void;
	});

/**
 * The tables `slide`'s boxes hold, which its PowerPoint file holds as tables
 * of PowerPoint's own. A table within another block, such as a list or a
 * table's cell, is written as its text.
 */
const powerPointTablesOn = (slide: Node): Node[] =>
	bodyOf(slide).children.flatMap((box) =>
		box.children.filter((block) => block.type.name === "table"),
	);
