import { ChevronDown, Download, type IconComponent } from "@nitric/suga-icons";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/ui/primitives/item.tsx";

/** A format a written file can be exported as, one of Export's menu items. */
export interface ExportOption {
	/** What the file is, such as "Word". */
	label: string;
	/** What the member gets, such as "Editable .docx document". */
	description: string;
	Icon: IconComponent;
	/** Undefined while this format is unavailable. */
	onSave: (() => void) | undefined;
}

/**
 * Export, in an open file's header: the formats the file can be saved as, each saved when chosen.
 * On a phone it's a submenu, so render it inside the header's File actions menu.
 */
export function FileExport({
	exports,
	submenu,
}: {
	exports: readonly ExportOption[];
	submenu: boolean;
}) {
	const items = exports.map(({ label, description, Icon, onSave }) => (
		<DropdownMenuItem key={label} disabled={!onSave} onClick={onSave}>
			<Item size="xs" className="w-full">
				<ItemMedia>
					<Icon aria-hidden />
				</ItemMedia>
				<ItemContent className="gap-0">
					<ItemTitle>{label}</ItemTitle>
					<ItemDescription>{description}</ItemDescription>
				</ItemContent>
			</Item>
		</DropdownMenuItem>
	));
	if (submenu) {
		return (
			<DropdownMenuSub>
				<DropdownMenuSubTrigger>
					<Download aria-hidden />
					Export
				</DropdownMenuSubTrigger>
				<DropdownMenuSubContent side="bottom" align="end" sideOffset={4} aria-label="Export">
					{items}
				</DropdownMenuSubContent>
			</DropdownMenuSub>
		);
	}
	return (
		<DropdownMenu>
			<DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
				<Download aria-hidden data-icon="inline-start" />
				Export
				<ChevronDown aria-hidden data-icon="inline-end" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto">
				{items}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
