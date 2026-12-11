import { cn } from "cn";
import { FileText } from "lucide-react";
import { type ReactNode, useId } from "react";
import { Button } from "@/ui/primitives/button.tsx";
import { FILE_KINDS } from "./file-kinds.tsx";
import type { RequestedFile } from "./file-requests.ts";

/**
 * A member's edit request among the messages, in place of their bubble: the
 * file it is for and the bot it went to, then the member's own words, not
 * what the editor added for the bot. View goes to the request where it was
 * asked, with its file open beside it.
 */
export function FileRequestCard({
	file,
	botName,
	header,
	instruction,
	highlighted = false,
	onView,
}: {
	/** The file it is for; a request names "a file" while its project's files load or once it is gone. */
	file: RequestedFile | undefined;
	/** The bot it went to, while the chat still lists it. */
	botName: string | undefined;
	/** Who wrote it, where the chat heads their run of messages with their name. */
	header?: ReactNode;
	/** The member's words, as the chat draws a message's text. */
	instruction: ReactNode;
	/** Whether it is pointed out for a moment, as one jumped to is. */
	highlighted?: boolean;
	/** Goes to it. Without it, no View is offered, as where its file is already open beside it. */
	onView?: () => void;
}) {
	const summaryId = useId();
	const Icon = file ? FILE_KINDS[file.kind].Icon : FileText;
	return (
		// Named by what it asks of which file, so a screen reader tells one request from the next.
		// biome-ignore lint/a11y/useSemanticElements: this groups a message's parts, not form controls, so a fieldset is wrong.
		<div
			role="group"
			aria-labelledby={summaryId}
			className={cn(
				"flex w-full min-w-0 max-w-80 flex-col gap-1.5 rounded-bubble border border-border bg-card px-3.5 pt-2.5 pb-3 transition-shadow duration-700",
				highlighted && "ring-2 ring-ring ring-offset-2 ring-offset-background",
			)}
		>
			{header}
			{/* The icon goes with the file's name inside the sentence, so a wrapped line starts at the card's edge. */}
			<p
				id={summaryId}
				className="m-0 min-w-0 wrap-anywhere text-muted-foreground text-xs leading-snug"
			>
				Edit request for{" "}
				<span className={file && "font-medium text-foreground"}>
					<Icon aria-hidden size={13} className="mr-0.5 inline align-text-bottom" />
					{file ? `“${file.title}”` : "a file"}
				</span>
				{botName && (
					<>
						{" "}
						sent to <span className="font-medium text-foreground">{botName}</span>
					</>
				)}
			</p>
			{instruction}
			{onView && (
				<Button
					variant="secondary"
					size="sm"
					aria-describedby={summaryId}
					className="mt-0.5 self-end"
					onClick={onView}
				>
					View
				</Button>
			)}
		</div>
	);
}
