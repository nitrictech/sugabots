import type { Node } from "@tiptap/pm/model";
import { type Editor, useEditorState } from "@tiptap/react";
import { cn } from "cn";
import { useId } from "react";
import { matchesMedia, REDUCED_MOTION } from "@/lib/media.ts";
import { Button } from "@/ui/primitives/button.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** A heading of the document, and where it starts. */
interface DocumentHeading {
	pos: number;
	level: 2 | 3;
	text: string;
}

/**
 * Jump to a section in a wide pane or full screen. The outline scrolls
 * independently of the document. It omits the level 1 title the page opens on.
 */
export function Outline({ editor }: { editor: Editor }) {
	const labelId = useId();
	const headings = useEditorState({
		editor,
		selector: ({ editor: current }) => headingsOf(current.state.doc),
	});
	// One heading is no outline.
	if (headings.length < 2) return null;
	function show(pos: number) {
		const heading = editor.view.nodeDOM(pos);
		if (heading instanceof HTMLElement)
			heading.scrollIntoView({
				behavior: matchesMedia(REDUCED_MOTION) ? "instant" : "smooth",
				block: "start",
			});
	}
	return (
		// Float in the centered document's margin so the outline can use the pane's
		// full height without pushing the text down.
		<nav
			aria-labelledby={labelId}
			className="sticky top-0 z-1 float-left hidden max-h-full w-56 flex-col pt-14 @7xl:flex"
		>
			<Heading id={labelId} level={2} variant="label" className="mx-8 mb-1">
				On this page
			</Heading>
			{/* The padding keeps the buttons' focus rings from being clipped. */}
			<div className="scroll-py-1 overflow-y-auto py-1 pr-2 pl-6">
				<Text as="div" tone="muted" className="flex flex-col gap-0.5">
					{headings.map(({ pos, level, text }) => (
						<Tooltip
							key={pos}
							onOpenChange={(open, details) => {
								if (!open) return;
								const label = details.trigger?.firstElementChild;
								if (label && label.scrollWidth <= label.clientWidth) details.cancel();
							}}
						>
							<TooltipTrigger
								render={
									<Button
										variant="ghost"
										size="xs"
										className="justify-start"
										onClick={() => show(pos)}
									/>
								}
							>
								<Text weight="normal" className={cn("truncate", level === 3 && "ml-3")}>
									{text}
								</Text>
							</TooltipTrigger>
							<TooltipContent side="right" className="wrap-anywhere">
								{text}
							</TooltipContent>
						</Tooltip>
					))}
				</Text>
			</div>
		</nav>
	);
}

function headingsOf(document: Node): DocumentHeading[] {
	const headings: DocumentHeading[] = [];
	document.forEach((block, pos) => {
		const level: unknown = block.attrs.level;
		const text = block.textContent.trim();
		if (block.type.name !== "heading" || text === "") return;
		if (level === 2 || level === 3) headings.push({ pos, level, text });
	});
	return headings;
}
