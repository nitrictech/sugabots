import type { LiveFileKind } from "@sugabots/contracts";
import { cn } from "cn";
import { FileText, Plus, Presentation, Upload } from "lucide-react";
import { useRef } from "react";

const starters = [
	{ kind: "markdown", label: "Document", Icon: FileText, color: "bg-secondary text-primary" },
	{ kind: "slides", label: "Slide deck", Icon: Presentation, color: "bg-secondary text-success" },
	{ kind: "import", label: "Import", Icon: Upload, color: "bg-secondary text-muted-foreground" },
] as const;

export function NewFile({
	creating,
	create,
	importFile,
}: {
	creating?: LiveFileKind | "import";
	create: (kind: LiveFileKind) => void;
	importFile: (source: File) => void;
}) {
	const picker = useRef<HTMLInputElement>(null);
	return (
		<section aria-label="New file" className="mx-4 mt-4 border-border border-b pb-5">
			<h2 className="mb-2 font-semibold text-foreground text-sm">New file</h2>
			<div className="grid max-w-xl grid-cols-2 gap-2 sm:grid-cols-3">
				{starters.map((starter) => (
					<button
						type="button"
						key={starter.kind}
						aria-busy={creating === starter.kind}
						disabled={Boolean(creating)}
						onClick={() => {
							if (starter.kind === "import") picker.current?.click();
							else create(starter.kind);
						}}
						className={cn(
							"focus-ring flex min-w-0 items-center gap-2 rounded-lg border bg-card p-3 text-left text-foreground text-sm hover:bg-accent",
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
						{starter.kind !== "import" && (
							<Plus
								size={14}
								aria-hidden="true"
								className="hidden text-muted-foreground sm:block"
							/>
						)}
					</button>
				))}
			</div>
			<input
				type="file"
				ref={picker}
				aria-label="Word or PowerPoint file"
				accept=".docx,.pptx"
				hidden
				onChange={(event) => {
					const source = event.currentTarget.files?.[0];
					event.currentTarget.value = "";
					if (source) importFile(source);
				}}
			/>
		</section>
	);
}
