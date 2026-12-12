import { cn } from "cn";

/** How many characters before the extension stay when a name is cut short. */
const MIDDLE_TRUNCATION_KEPT = 3;

/** Shows `text` on one line, cutting from its middle when it is too long, so its end and extension stay. */
export function MiddleTruncated({ text, className }: { text: string; className?: string }) {
	const extensionLength = parseExtension(text).length;
	const tailLength = Math.min(Math.ceil(text.length / 2), extensionLength + MIDDLE_TRUNCATION_KEPT);
	return (
		<span className={cn("flex min-w-0 whitespace-nowrap", className)}>
			<span className="truncate">{text.slice(0, text.length - tailLength)}</span>
			<span className="shrink-0">{text.slice(text.length - tailLength)}</span>
		</span>
	);
}

/**
 * The part of `name` after its last dot, lowercased, or "" when it has none, as
 * `lib/file-looks.ts` reads a file's extension. A copy, as a primitive imports nothing from the app.
 */
function parseExtension(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}
