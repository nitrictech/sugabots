import type { LiveFileKind } from "@sugabots/contracts";
import { cn } from "cn";
import { FileText, Plus, Presentation } from "lucide-react";
import { Button } from "@/ui/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";

const starters = [
	{ kind: "markdown", label: "Document", Icon: FileText, color: "bg-chip text-link" },
	{ kind: "slides", label: "Slide deck", Icon: Presentation, color: "bg-chip text-success-text" },
] as const;

export function NewFile({
	compact,
	creating,
	create,
}: {
	compact: boolean;
	creating?: LiveFileKind;
	create: (kind: LiveFileKind) => void;
}) {
	if (compact) {
		return (
			<DropdownMenu>
				<DropdownMenuTrigger
					render={<Button variant="secondary" size="sm" />}
					disabled={Boolean(creating)}
					aria-busy={Boolean(creating)}
				>
					<Plus aria-hidden="true" />
					New file
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end">
					{starters.map(({ kind, label, Icon }) => (
						<DropdownMenuItem key={kind} onClick={() => create(kind)}>
							<Icon aria-hidden="true" />
							{label}
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		);
	}
	return (
		<section aria-label="New file" className="mx-4 mt-4 border-border border-b pb-5">
			<h2 className="mb-2 font-semibold text-foreground text-sm">New file</h2>
			<div className="grid max-w-xl grid-cols-2 gap-2">
				{starters.map((starter) => (
					<button
						type="button"
						key={starter.kind}
						aria-busy={creating === starter.kind}
						disabled={Boolean(creating)}
						onClick={() => create(starter.kind)}
						className={cn(
							"focus-ring flex min-w-0 items-center gap-2 rounded-lg border bg-card p-3 text-left text-foreground text-sm hover:bg-hover",
							creating === starter.kind ? "border-primary" : "border-border",
						)}
					>
						<span
							className={cn(
								"flex size-8 shrink-0 items-center justify-center rounded-md",
								starter.color,
							)}
						>
							<starter.Icon size={18} aria-hidden="true" />
						</span>
						<span className="flex-1 font-medium">{starter.label}</span>
						<Plus size={14} aria-hidden="true" className="hidden text-subtle-foreground sm:block" />
					</button>
				))}
			</div>
		</section>
	);
}
