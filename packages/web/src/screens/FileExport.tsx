import { ChevronDown, Download, type IconComponent } from "@nitric/suga-icons";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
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

/** Export, in an open file's header: the formats the file can be saved as, each saved when chosen. */
export function FileExport({ exports }: { exports: readonly ExportOption[] }) {
	const desktop = useMediaQuery(SIDE_BY_SIDE);
	return (
		<DropdownMenu>
			{desktop ? (
				<DropdownMenuTrigger render={<Button variant="outline" size="sm" />}>
					<Download aria-hidden data-icon="inline-start" />
					Export
					<ChevronDown aria-hidden data-icon="inline-end" />
				</DropdownMenuTrigger>
			) : (
				<IconButton label="Export" floatsOnPhone render={<DropdownMenuTrigger />}>
					<Download aria-hidden />
				</IconButton>
			)}
			<DropdownMenuContent align="end" className="w-auto">
				{exports.map(({ label, description, Icon, onSave }) => (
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
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
