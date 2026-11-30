import { cn } from "cn";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useState } from "react";
import { callToAction } from "@/landing/call-to-action";

const COPIED_FEEDBACK_MS = 1600;

/** Copies the page as Markdown, for pasting into a chat with an AI assistant. */
export function CopyPageButton({ markdown }: { markdown: string }) {
	const [copied, setCopied] = useState(false);

	async function copy() {
		await navigator.clipboard.writeText(markdown);
		setCopied(true);
		setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
	}

	return (
		<button
			type="button"
			onClick={copy}
			className={cn(callToAction({ variant: "secondary", size: "small" }), "w-fit gap-1.5")}
		>
			{copied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
			{copied ? "Copied" : "Copy as Markdown"}
		</button>
	);
}
