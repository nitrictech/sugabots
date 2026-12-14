import type { BotParticipant, MemberParticipant } from "@sugabots/contracts";
import { cn } from "cn";
import { listNames } from "@/lib/name-list.ts";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Somebody the indicator shows: a bot at work on its reply, or a member writing in the composer. */
export type Typer = Pick<BotParticipant | MemberParticipant, "kind" | "id" | "name">;

/** Whether there is anybody to show, which `TypingIndicator` needs. */
export function anyoneTyping<T extends Typer>(
	typers: readonly T[],
): typers is readonly [T, ...T[]] {
	return typers.length > 0;
}

/**
 * Who is typing, as one quiet line of a spinner and their names. What a bot
 * is doing meanwhile is the tool line above.
 */
export function TypingIndicator({
	typers,
	className,
}: {
	typers: readonly [Typer, ...Typer[]];
	/** Merged over its own; its inset is a message row's by default, so it lines up with the messages. */
	className?: string;
}) {
	const label = typingLabel(typers);
	return (
		<div className={cn("flex h-7 items-center px-5", className)}>
			<Text
				as="div"
				role="status"
				aria-label={label}
				size="xs"
				weight="medium"
				tone="muted"
				className="flex min-w-0 items-center gap-2"
			>
				<Spinner aria-hidden className="size-3" />
				<span aria-hidden className="truncate" title={label}>
					{label}
				</span>
			</Text>
		</div>
	);
}

/** "Ana is typing", "Ana and Ben are typing", "Ana, Ben and 2 others are typing". */
function typingLabel(typers: readonly [Typer, ...Typer[]]): string {
	return `${listNames(typers.map((typer) => typer.name))} ${typers.length === 1 ? "is" : "are"} typing`;
}
