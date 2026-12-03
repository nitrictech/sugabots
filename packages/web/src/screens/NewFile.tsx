import { cn } from "cn";
import { FileText, Plus } from "lucide-react";
import { Button } from "@/ui/button.tsx";

export function NewFile({
	compact,
	creating = false,
	create,
}: {
	compact: boolean;
	creating?: boolean;
	create: () => void;
}) {
	if (compact) {
		return (
			<Button
				variant="secondary"
				size="sm"
				disabled={creating}
				aria-busy={creating}
				onClick={create}
			>
				<Plus aria-hidden="true" />
				New document
			</Button>
		);
	}
	return (
		<section aria-label="New file" className="mx-4 mt-4 border-border border-b pb-5">
			<h2 className="mb-2 font-semibold text-foreground text-sm">New file</h2>
			<button
				type="button"
				aria-busy={creating}
				disabled={creating}
				onClick={create}
				className={cn(
					"focus-ring flex w-full max-w-2xs items-center gap-2 rounded-lg border bg-card p-3 text-left text-foreground text-sm hover:bg-hover",
					creating ? "border-primary" : "border-border",
				)}
			>
				<span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-chip text-link">
					<FileText size={18} aria-hidden="true" />
				</span>
				<span className="flex-1 font-medium">Document</span>
				<Plus size={14} aria-hidden="true" className="hidden text-subtle-foreground sm:block" />
			</button>
		</section>
	);
}
