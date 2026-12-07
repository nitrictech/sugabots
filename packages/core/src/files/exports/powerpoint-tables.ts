import { PowerPointTablesTooLarge } from "@sugabots/contracts/errors/files";
import { bodyOf } from "@sugabots/contracts/live-slides";
import type { Node } from "@tiptap/pm/model";
import { Effect } from "effect";
import { tableGridOf } from "./slide-design.ts";

/**
 * PptxGenJS holds every grid cell in memory, including padding and cells
 * covered by a merge. One budget across all tables bounds the render
 * worker's memory until it finishes writing the deck.
 */
const MOST_POWERPOINT_TABLE_CELLS = 20_000;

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
			for (const [tableIndex, table] of powerPointTablesOn(slide).entries()) {
				const rows = table.childCount;
				const { columns } = tableGridOf(table);
				cells += rows * columns;
				if (cells > MOST_POWERPOINT_TABLE_CELLS) {
					return Effect.fail(
						new PowerPointTablesTooLarge({
							slide: index + 1,
							table: tableIndex + 1,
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
