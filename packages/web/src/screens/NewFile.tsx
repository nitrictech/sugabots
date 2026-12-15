import type { LiveFileKind } from "@sugabots/contracts";
import { FileText, Presentation, Upload } from "lucide-react";
import { useRef } from "react";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";

export interface NewFileProps {
	creating?: LiveFileKind | "import";
	create: (kind: LiveFileKind) => void;
	importFile: (source: File) => void;
}

/**
 * New file and its menu: a document, a slide deck, or one imported from Word
 * or PowerPoint. `outline` in a list's header; `default` as an empty page's
 * next step.
 */
export function NewFile({
	creating,
	create,
	importFile,
	variant,
}: NewFileProps & { variant: "outline" | "default" }) {
	const picker = useRef<HTMLInputElement>(null);
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger
					disabled={Boolean(creating)}
					render={<Button variant={variant} size="sm" />}
				>
					{creating && <Spinner data-icon="inline-start" />}
					New file
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-auto">
					<DropdownMenuItem onClick={() => create("markdown")}>
						<FileText aria-hidden /> Document
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => create("slides")}>
						<Presentation aria-hidden /> Slide deck
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => picker.current?.click()}>
						<Upload aria-hidden /> Import
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
			<Input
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
		</>
	);
}
