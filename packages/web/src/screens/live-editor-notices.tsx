import type { ReactNode } from "react";
import { Button } from "@/ui/primitives/button.tsx";
import type { EditedNoun } from "./live-editor.tsx";

/*
 * Kept apart from the editors, whose libraries load with the first file
 * opened live, so a file's stage can say why its editor is closed without them.
 */

/** Something the member should know about the document, in a row across the top of it. */
export function Notice({ children }: { children: ReactNode }) {
	return (
		<div
			role="alert"
			className="flex items-center gap-3 border-border border-b bg-secondary px-4 py-2 text-foreground text-xs"
		>
			{children}
		</div>
	);
}

/**
 * Says the editor has stopped, as the file holds content this editor can't,
 * or the API refused this editor as built for another, and how to get one
 * that can.
 */
export function OutOfDateNotice({ noun }: { noun: EditedNoun }) {
	return (
		<Notice>
			<span className="min-w-0 flex-1">
				This {noun} has content this tab can't show, so editing here is off. Reload to get the
				latest editor. Nothing in the {noun} was changed.
			</span>
			<Button size="sm" onClick={() => window.location.reload()}>
				Reload
			</Button>
		</Notice>
	);
}
