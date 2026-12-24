import {
	Columns2PlusLeft,
	Columns2PlusRight,
	type IconComponent,
	Rows2PlusBottom,
	Rows2PlusTop,
	Trash,
} from "@nitric/suga-icons";
import type { Editor } from "@tiptap/react";
import {
	changeTable,
	type FollowedTableCells,
	TABLE_CHANGE_BLOCKED_WORDS,
	type TableChange,
	tableChangesAt,
	whereFollowedTableCellsAre,
} from "@/lib/deck-table.ts";
import {
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** What the menu calls each change, and its icon. */
const ITEMS: Record<TableChange, { label: string; Icon: IconComponent; variant?: "destructive" }> =
	{
		insertRowAbove: { label: "Insert row above", Icon: Rows2PlusTop },
		insertRowBelow: { label: "Insert row below", Icon: Rows2PlusBottom },
		insertColumnLeft: { label: "Insert column left", Icon: Columns2PlusLeft },
		insertColumnRight: { label: "Insert column right", Icon: Columns2PlusRight },
		deleteRow: { label: "Delete row", Icon: Trash, variant: "destructive" },
		deleteColumn: { label: "Delete column", Icon: Trash, variant: "destructive" },
	};

/**
 * The items of a slide's menu that add and delete the rows and columns of a
 * table where `cells` are, the cells the menu was opened in, followed
 * through anybody's changes, behind a separator. Each acts on those cells
 * alone, and one that can't says why under its name, or once over them all
 * when none can for the same reason, as while the member is suggesting.
 * Nothing once one of the cells is gone, or another cell comes between them,
 * as a row added among them does, so none acts on any other cells.
 */
export function TableMenuItems({ editor, cells }: { editor: Editor; cells: FollowedTableCells }) {
	const found = whereFollowedTableCellsAre(editor.state.doc, cells);
	const changes = found && tableChangesAt(editor.state, found);
	if (!changes) return null;

	/** Makes `change` where the cells are now. */
	function changeFromMenu(change: TableChange) {
		const now = whereFollowedTableCellsAre(editor.state.doc, cells);
		const changing = now && changeTable(editor.state, now, change);
		if (changing) editor.view.dispatch(changing);
	}

	// A reason every item shares is said once, over them, not under each.
	const reasons = new Set(changes.map(({ blocked }) => blocked));
	const shared = reasons.size === 1 ? changes[0]?.blocked : undefined;

	return (
		<>
			<DropdownMenuSeparator />
			<DropdownMenuGroup>
				{shared && <DropdownMenuLabel>{TABLE_CHANGE_BLOCKED_WORDS[shared]}</DropdownMenuLabel>}
				{changes.map(({ change, blocked }) => {
					const { label, Icon, variant } = ITEMS[change];
					return (
						<DropdownMenuItem
							key={change}
							variant={variant}
							disabled={blocked !== undefined}
							onClick={() => changeFromMenu(change)}
						>
							<Icon aria-hidden />
							<span className="flex flex-col">
								{label}
								{blocked && !shared && (
									<Text size="xs" tone="muted">
										{TABLE_CHANGE_BLOCKED_WORDS[blocked]}
									</Text>
								)}
							</span>
						</DropdownMenuItem>
					);
				})}
			</DropdownMenuGroup>
		</>
	);
}
