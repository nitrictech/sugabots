import { ArrowDown } from "@nitric/suga-icons";
import { cn } from "cn";
import { type FocusEvent, type ReactNode, type Ref, useRef } from "react";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import type { ChatLogPosition } from "./chat-log-position.ts";

/**
 * The scrolling log of a chat's messages, in a centered column of reading
 * width, anchored to its foot, so a short chat sits just above `footer`.
 * Above `children`, a way to load older messages while there are any, and
 * `intro` once there are none. Scrolled up from the foot, Go to latest floats
 * just above `footer`.
 */
export function ChatLog({
	position,
	messages,
	intro,
	clearsFloatingDetails = false,
	columnRef,
	underHeader = false,
	footer,
	children,
}: {
	position: Pick<
		ChatLogPosition,
		| "attachViewport"
		| "viewport"
		| "onScroll"
		| "footInView"
		| "settledAtLatest"
		| "loadOlder"
		| "scrollToLatestFrom"
	>;
	/** How loading the chat's pages of messages stands. */
	messages: {
		isError: boolean;
		isSuccess: boolean;
		hasNextPage: boolean;
		isFetchingNextPage: boolean;
		hasPreviousPage: boolean;
		isFetchingPreviousPage: boolean;
		fetchPreviousPage: () => Promise<unknown>;
	};
	/** The top of the chat, shown once there is nothing older to load. */
	intro: ReactNode;
	/**
	 * Whether Details' floating cards are over the log's right edge, so its
	 * column makes way for them. The room is inside the scrolling, so the
	 * scrollbar stays at the edge, beside the cards rather than under them.
	 */
	clearsFloatingDetails?: boolean;
	/** The column the messages are in, which a header over them is measured against. */
	columnRef?: Ref<HTMLDivElement>;
	/** Whether the header sits over the log from a tablet up, so the first message starts clear of it. */
	underHeader?: boolean;
	/**
	 * What stays at the foot of the log, such as the composer. From a tablet
	 * up it has the page's background, which the messages fade into just above
	 * it, so none shows under the composer or the line beneath it. On a phone
	 * it has none, as the messages scroll on under it and the tabs.
	 */
	footer?: ReactNode;
	children: ReactNode;
}) {
	const aboveFooter = useRef<HTMLDivElement>(null);

	/** Tab can land behind the header, the composer or Go to latest, all inside the scroll area. */
	function showFocusedAction({ currentTarget, target }: FocusEvent<HTMLDivElement>) {
		// Leave portal contents, pointer clicks and jumps to a whole message where they are.
		if (!currentTarget.contains(target) || target.tabIndex < 0 || !target.matches(":focus-visible"))
			return;
		const viewport = position.viewport.current;
		if (!viewport) return;
		const frame = viewport.getBoundingClientRect();
		const top = frame.top + Number.parseFloat(getComputedStyle(viewport).paddingTop);
		const bottom = aboveFooter.current?.getBoundingClientRect().top ?? frame.bottom;
		const action = target.getBoundingClientRect();
		if (action.top >= top && action.bottom <= bottom) return;
		const centered = Math.max(0, (bottom - top - action.height) / 2);
		viewport.scrollTop += action.top - top - centered;
	}

	return (
		<div
			ref={position.attachViewport}
			onScroll={position.onScroll}
			className={cn(
				// Only the right padding glides, as Details float over the log. Were the top's to glide as
				// the header moves aside, the log would shrink and scroll itself up a little each frame,
				// which reads as the viewer leaving the latest message.
				"flex flex-chat-viewport flex-col overflow-x-hidden overflow-y-auto pt-3 transition-clear-details duration-300 ease-out max-md:pt-safe-offset-16 motion-reduce:transition-none",
				underHeader && "md:pt-16",
				clearsFloatingDetails && "md:pr-clear-details",
			)}
		>
			<div
				ref={columnRef}
				role="log"
				aria-label="Chat messages"
				onFocus={showFocusedAction}
				className={cn(
					// Fills what the footer leaves, so a short chat needs no scrolling.
					"mx-auto flex w-full max-w-3xl shrink-0 grow flex-col justify-end pb-4",
					!position.settledAtLatest && "max-md:invisible",
				)}
			>
				{messages.isError && (
					<div className="px-5">
						<Alert variant="destructive">
							Messages couldn't be loaded. Reload the page to try again.
						</Alert>
					</div>
				)}
				{messages.hasNextPage && (
					<Button
						variant="link"
						size="xs"
						className="self-center max-md:min-h-11"
						disabled={messages.isFetchingNextPage || messages.isFetchingPreviousPage}
						onClick={() => void position.loadOlder()}
					>
						{messages.isFetchingNextPage ? "Loading…" : "Load older messages"}
					</Button>
				)}
				{messages.isSuccess && !messages.hasNextPage && intro}
				{children}
				{messages.hasPreviousPage && (
					<div className="flex items-center justify-center gap-4 max-md:[&_button]:min-h-11">
						<Button
							variant="link"
							size="xs"
							disabled={messages.isFetchingPreviousPage || messages.isFetchingNextPage}
							onClick={() => void messages.fetchPreviousPage()}
						>
							{messages.isFetchingPreviousPage ? "Loading…" : "Load newer messages"}
						</Button>
						<Button
							variant="link"
							size="xs"
							onClick={(event) => position.scrollToLatestFrom(event.currentTarget)}
						>
							Go to latest
						</Button>
					</div>
				)}
			</div>
			{footer && (
				<div className="sticky bottom-0 z-10 shrink-0 md:bg-background md:before:pointer-events-none md:before:absolute md:before:inset-x-0 md:before:bottom-full md:before:h-4 md:before:bg-linear-to-t md:before:from-background">
					<div
						ref={aboveFooter}
						className="pointer-events-none absolute inset-x-0 bottom-full flex justify-center pb-3"
					>
						{position.settledAtLatest && !position.footInView && (
							<Button
								variant="ghost"
								size="sm"
								className="glass pointer-events-auto rounded-full text-foreground max-md:h-11 max-md:px-4 max-md:text-sm max-md:active:bg-foreground/10"
								// Keeps the focus, and so the cursor, in the draft.
								onMouseDown={(event) => event.preventDefault()}
								onClick={(event) => position.scrollToLatestFrom(event.currentTarget)}
							>
								<ArrowDown aria-hidden />
								Go to latest
							</Button>
						)}
					</div>
					{footer}
				</div>
			)}
		</div>
	);
}
