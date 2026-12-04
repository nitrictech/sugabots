import { cn } from "cn";
import { ChevronLeft, X } from "lucide-react";
import type { ReactNode } from "react";
import { usePanelKeys } from "@/lib/panel-keys.ts";
import { BackButton, useLeave } from "@/ui/back-button.tsx";
import { FLOATING_ON_PHONE, IconButton } from "@/ui/icon-button.tsx";
import { StageFullScreen } from "./stage-full-screen.ts";

/**
 * Closes a `Stage`, showing what was open under it. `replace` asks for that in
 * the stage's place in history, rather than as a page after it, for a phone's
 * Back from a stage that was the first page opened.
 */
export type CloseStage = (how?: { replace: boolean }) => void;

/**
 * The level a view inside a stage was opened from, such as a project's
 * automations above one of them, which its Back returns to.
 */
export interface StageParent {
	/** Where Back goes, as a screen reader hears it: "Back to" this. */
	name: string;
	onBack: () => void;
}

/**
 * Back to `parent`, before the title of a view inside a stage, on any screen,
 * so going into the view and back out reads as moving down and up a level.
 */
export function StageBack({ parent }: { parent: StageParent }) {
	return (
		<IconButton
			label={`Back to ${parent.name}`}
			variant="bar"
			onClick={parent.onBack}
			className={cn("-ml-1.5 text-muted-foreground hover:text-foreground", FLOATING_ON_PHONE)}
		>
			<ChevronLeft size={18} strokeWidth={2} />
		</IconButton>
	);
}

/**
 * Closes a `Stage`, or a view standing in for one, at the right of its header,
 * or ends its full screen, as `label` says; a phone closes it with Back instead.
 */
export function StageClose({ onClose, label = "Close" }: { onClose: () => void; label?: string }) {
	return (
		<IconButton label={label} variant="bar" onClick={onClose} className="max-md:hidden">
			<X size={16} strokeWidth={1.75} />
		</IconButton>
	);
}

/**
 * Something a bot made or is doing, opened large beside its chat or a
 * list so it can be talked about while it is looked at. On a phone it covers
 * them.
 * With `parent`, it is a view inside another, and its Back, before the
 * title, returns there, as Escape does; without, Escape closes it. While
 * `fullScreen` is on it covers the whole window. Escape and the header X
 * exit full screen and keep the stage open.
 */
export function Stage({
	label,
	navigation,
	icon,
	title,
	byline,
	note,
	actions,
	toolbar,
	fullScreen,
	parent,
	onClose,
	children,
}: {
	/** Its name, as assistive technology announces it. */
	label: string;
	navigation?: ReactNode;
	/** An `IconTile`, or another mark of what is shown. */
	icon: ReactNode;
	title: ReactNode;
	/** A quieter line under the title, such as who made it and when. */
	byline?: ReactNode;
	/** A quiet word after the title, such as whether what is shown is saved. */
	note?: ReactNode;
	/** Covering the whole window, on screens wider than a phone, where it already covers the page. */
	fullScreen?: { on: boolean; onExit: () => void };
	/** Controls for what is shown, before Close. */
	actions?: ReactNode;
	/** File editing controls that move below the title when the pane is narrow. */
	toolbar?: ReactNode;
	/** The view this one was opened from, when it is one level inside another. */
	parent?: StageParent;
	onClose: CloseStage;
	children: ReactNode;
}) {
	const { leave } = useLeave();
	const exitFullScreen = fullScreen?.on ? fullScreen.onExit : undefined;
	const keys = usePanelKeys<HTMLElement>(() => {
		if (exitFullScreen) return exitFullScreen();
		return parent ? parent.onBack() : onClose();
	});
	return (
		<section
			aria-label={label}
			data-full-screen={fullScreen?.on || undefined}
			{...keys}
			className={cn(
				"group/stage flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none max-md:absolute max-md:inset-0 max-md:z-40",
				fullScreen?.on && "md:fixed md:inset-0 md:z-40",
			)}
		>
			<header
				className={cn(
					"@container/stage-header flex shrink-0 items-center gap-x-2 border-border border-b pr-3 pl-4 max-md:border-b-0 max-md:px-4 max-md:pt-safe-or-3 max-md:pb-2",
					toolbar ? "min-h-14 flex-wrap" : "h-14 max-md:h-auto",
					navigation && "md:pl-6",
				)}
			>
				{parent && <StageBack parent={parent} />}
				{/* On a phone it covers the page it was opened from, so it goes back to it, as a phone's pages do. */}
				{!parent && (
					<BackButton
						// Opened first, it is replaced, so Back from what shows does not return to it.
						onClick={() => leave(() => onClose({ replace: true }))}
						className="md:hidden"
					/>
				)}
				{navigation}
				{!parent && <span className="contents max-md:hidden">{icon}</span>}
				<div
					className={cn(
						"flex min-w-0 flex-1 flex-col justify-center leading-snug",
						!navigation && "pl-1",
						toolbar && "min-h-11",
					)}
				>
					<div className="flex min-w-0 items-baseline gap-2.5">
						<h2
							aria-label={label}
							className="m-0 truncate font-medium text-sm text-foreground max-md:font-semibold max-md:text-base"
						>
							{title}
						</h2>
						{note && <span className="shrink-0 text-subtle-foreground text-xs">{note}</span>}
					</div>
					{byline && <p className="m-0 truncate text-subtle-foreground text-xs">{byline}</p>}
				</div>
				{actions}
				<div
					className={
						toolbar
							? "flex w-full flex-wrap items-center gap-2 pb-2 @4xl/stage-header:contents"
							: "contents"
					}
				>
					{toolbar}
					<StageClose
						label={exitFullScreen ? "Exit full screen" : undefined}
						onClose={exitFullScreen ?? (() => onClose())}
					/>
				</div>
			</header>
			<div className="flex min-h-0 flex-1 flex-col px-6 pt-4 pb-6 max-md:px-3 max-md:pb-tab-bar-offset-3">
				<StageFullScreen value={fullScreen?.on ?? false}>{children}</StageFullScreen>
			</div>
		</section>
	);
}
