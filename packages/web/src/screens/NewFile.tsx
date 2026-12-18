import type { LiveFileKind } from "@sugabots/contracts";
import { FileText, Presentation, Upload } from "lucide-react";
import { useRef } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";

export interface NewFileProps {
	creating?: LiveFileKind | "import";
	create: (kind: LiveFileKind) => void;
	importFile: (source: File) => void;
}

/**
 * New file and its menu: a document, a slide deck, or one imported from Word
 * or PowerPoint.
 */
export function NewFile({ creating, create, importFile }: NewFileProps) {
	const picker = useRef<HTMLInputElement>(null);
	return (
		<>
			<DropdownMenu>
				<PageAddButton menu pending={Boolean(creating)}>
					New file
				</PageAddButton>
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
