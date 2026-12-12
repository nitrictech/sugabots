import { cn } from "cn";
import type { ReactNode } from "react";

const tones = {
	working: { badge: "bg-success/12 text-success", dot: "bg-success" },
	off: { badge: "bg-secondary text-muted-foreground", dot: "bg-muted-foreground" },
	failed: { badge: "bg-destructive/12 text-destructive", dot: "bg-destructive" },
};

/**
 * Show a persistent state in a short label. Pair the dot with words so color
 * is never the only cue. Use StatusMessage to announce the result of an action.
 */
export function StatusBadge({
	tone = "working",
	children,
}: {
	/** Off means configured but disabled. Failed means the last check didn't succeed. */
	tone?: keyof typeof tones;
	children: ReactNode;
}) {
	return (
		<span
			className={cn(
				"flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 font-medium text-xs",
				tones[tone].badge,
			)}
		>
			<span aria-hidden className={cn("size-1.5 rounded-full", tones[tone].dot)} />
			{children}
		</span>
	);
}

/** Announce a brief result. Put errors that need a recovery action in an Alert. */
export function StatusMessage({
	variant,
	children,
}: {
	variant: "success" | "error";
	children: ReactNode;
}) {
	const failed = variant === "error";
	return (
		<span
			role={failed ? "alert" : "status"}
			className={cn(
				"flex min-w-0 items-center gap-1.5 text-xs",
				failed ? "text-destructive" : "text-muted-foreground",
			)}
		>
			<span
				aria-hidden
				className={cn(
					"size-1.5 shrink-0 rounded-full",
					failed ? tones.failed.dot : tones.working.dot,
				)}
			/>
			{children}
		</span>
	);
}
