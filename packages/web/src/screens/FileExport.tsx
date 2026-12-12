import { cn } from "cn";
import { ChevronDown, Download, type LucideIcon } from "lucide-react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";

export const fileActionClass =
	"focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-border bg-secondary px-2.5 font-medium text-foreground text-xs transition-colors max-md:glass max-md:h-11 max-md:rounded-full max-md:border-0 max-md:px-3.5 max-md:active:bg-foreground/10";

/** A format a written file can be exported as, one of Export's menu items. */
export interface ExportOption {
	/** What the file is, such as "Word". */
	label: string;
	/** What the member gets, such as "Editable .docx document". */
	description: string;
	Icon: LucideIcon;
	/** Undefined while this format is unavailable. */
	onSave: (() => void) | undefined;
}

/** Export, in an open file's header: the formats the file can be saved as, each saved when chosen. */
export function FileExport({ exports }: { exports: readonly ExportOption[] }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				className={cn(
					fileActionClass,
					"hover:bg-accent data-popup-open:bg-accent max-md:data-popup-open:bg-foreground/10",
				)}
			>
				<Download aria-hidden size={13} />
				Export
				<ChevronDown aria-hidden size={12} className="text-muted-foreground" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto">
				{exports.map(({ label, description, Icon, onSave }) => (
					<DropdownMenuItem key={label} disabled={!onSave} onClick={onSave}>
						<Icon aria-hidden />
						<span className="flex min-w-0 flex-1 flex-col">
							{label}
							<span className="text-muted-foreground text-xs">{description}</span>
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
