import { cn } from "cn";
import { type ReactNode, type Ref, useCallback } from "react";
import { Alert } from "@/ui/alert.tsx";
import { Button } from "@/ui/button.tsx";
import type { ChatLogPosition } from "./chat-log-position.ts";

/**
 * The scrolling log of a chat's messages, in a centred column of reading
 * width, anchored to its foot, so a short chat sits just above `footer`.
 * Above `children`, a way to load older messages while there are any, and
 * `intro` once there are none.
 */
export function ChatLog({
	position,
	messages,
	intro,
	clearsFloatingDetails = false,
	onScrollbarWidthChange,
	columnRef,
	underHeader = false,
	footer,
	children,
}: {
	position: Pick<ChatLogPosition, "attachViewport" | "onScroll" | "settledAtLatest" | "loadOlder">;
	/** How loading the chat's pages of messages stands. */
	messages: {
		isError: boolean;
		isSuccess: boolean;
		hasNextPage: boolean;
		isFetchingNextPage: boolean;
	};
	/** The top of the chat, shown once there is nothing older to load. */
	intro: ReactNode;
	/**
	 * Whether Details' floating cards are over the log's right edge, so its
	 * column makes way for them. The room is inside the scrolling, so the
	 * scrollbar stays at the edge, beside the cards rather than under them.
	 */
	clearsFloatingDetails?: boolean;
	/**
	 * Told how wide the log's scrollbar is, and again whenever that changes:
	 * 0 where scrollbars only show while scrolling, or while nothing overflows.
	 */
	onScrollbarWidthChange?: (px: number) => void;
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
	const { attachViewport } = position;
	const viewportRef = useCallback(
		(element: HTMLDivElement | null) => {
			const detach = attachViewport(element);
			if (!element || !onScrollbarWidthChange) return detach;
			const stopReporting = reportScrollbarWidth(element, onScrollbarWidthChange);
			return () => {
				stopReporting();
				detach?.();
			};
		},
		[attachViewport, onScrollbarWidthChange],
	);
	return (
		<div
			ref={viewportRef}
			onScroll={position.onScroll}
			className={cn(
				"flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto pt-3 transition-all duration-300 ease-out max-md:pt-safe-offset-16 motion-reduce:transition-none",
				underHeader && "md:pt-16",
				clearsFloatingDetails && "md:pr-clear-details",
			)}
		>
			<div
				ref={columnRef}
				role="log"
				aria-label="Chat messages"
				className={cn(
					// Fills what the footer leaves, so a short chat needs no scrolling.
					"mx-auto flex w-full max-w-3xl shrink-0 grow flex-col justify-end pb-4",
					!position.settledAtLatest && "max-md:invisible",
				)}
			>
				{messages.isError && (
					<div className="px-5">
						<Alert>Messages could not be loaded. Reload this page to try again.</Alert>
					</div>
				)}
				{messages.hasNextPage && (
					<Button
						variant="link"
						size="bare"
						className="self-center"
						disabled={messages.isFetchingNextPage}
						onClick={() => void position.loadOlder()}
					>
						{messages.isFetchingNextPage ? "Loading…" : "Load older messages"}
					</Button>
				)}
				{messages.isSuccess && !messages.hasNextPage && intro}
				{children}
			</div>
			{footer && (
				<div className="sticky bottom-0 z-10 shrink-0 md:bg-background md:before:pointer-events-none md:before:absolute md:before:inset-x-0 md:before:bottom-full md:before:h-4 md:before:bg-linear-to-t md:before:from-background">
					{footer}
				</div>
			)}
		</div>
	);
}

/** Calls `report` with how wide `element`'s scrollbar is, now and each time its size or overflow changes it. */
function reportScrollbarWidth(element: HTMLElement, report: (px: number) => void): () => void {
	const observer = new ResizeObserver(() => report(element.offsetWidth - element.clientWidth));
	observer.observe(element);
	return () => observer.disconnect();
}
