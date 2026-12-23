import { FileText, Presentation, Upload } from "@nitric/suga-icons";
import type { LiveFileKind } from "@sugabots/contracts";
import { type ReactNode, useRef } from "react";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { usePageMenu } from "@/ui/primitives/page-actions.tsx";

export interface NewFileProps {
	creating?: LiveFileKind | "import";
	create: (kind: LiveFileKind) => void;
	importFile: (source: File) => void;
}

/** The phone and desktop triggers share one menu and one file picker. */
export function NewFileMenu({
	children,
	create,
	importFile,
}: NewFileProps & { children: ReactNode }) {
	const menu = usePageMenu();
	const picker = useRef<HTMLInputElement>(null);
	return (
		<>
			<DropdownMenu {...menu}>
				{children}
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
				aria-label="Word, PowerPoint or Markdown file"
				accept=".docx,.pptx,.md,.markdown"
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
