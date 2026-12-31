import { ChevronLeft, ChevronLeft20, X } from "@nitric/suga-icons";
import { cn } from "cn";
import type { ReactElement, ReactNode } from "react";
import { useLeave } from "@/lib/back-navigation.ts";
import { usePanelKeys } from "@/lib/panel-keys.ts";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { PageTitle } from "./PageTitle.tsx";
import { SidebarToggle } from "./SidebarToggle.tsx";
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
			shape="square"
			floatsOnPhone
			onClick={parent.onBack}
			className="-ml-1.5"
		>
			<ChevronLeft className="max-md:hidden" />
			<ChevronLeft20 className="md:hidden" />
		</IconButton>
	);
}

/**
 * Closes a `Stage`, or a view standing in for one, at the right of its header;
 * a phone closes it with Back instead.
 */
export function StageClose({ onClose }: { onClose: () => void }) {
	return (
		<IconButton label="Close" shape="square" onClick={onClose} className="max-md:hidden">
			<X />
		</IconButton>
	);
}

/*
 * On a line of the title's block, the room the block asks for beside a
 * toolbar: the line's own width, up to `max-w-48`. The toolbar takes a row of
 * its own only when the header can't give the block that. `min-w-full` then
 * lets the line fill the block however wide it is, since a least width beats a
 * greatest one, and a percentage counts for nothing in the room asked for.
 */
const TITLE_ROOM_BESIDE_TOOLBAR = "max-w-48 min-w-full";

/** The space a stage leaves around what it shows. */
export const STAGE_BODY_PADDING = "tab-bar-clearance p-6 max-md:px-3 max-md:pt-4 max-md:pb-3";

/** Supply a title control in place of the text, keeping the stage's heading level and name. */
export type RenderStageHeading = (control?: ReactElement) => ReactElement;

/**
 * Something a bot made or is doing, opened large beside its chat or a
 * list so it can be talked about while it is looked at. On a phone it covers
 * them.
 * With `parent`, it is a view inside another, and its Back, before the
 * title, returns there, as Escape does; without, Escape closes it. While
 * `fullScreen` is on it covers the whole window, and Escape first ends that.
 */
export function Stage({
	label,
	pageTitle = label,
	navigation,
	icon,
	title,
	renderTitle,
	byline,
	note,
	actions,
	toolbar,
	fullScreen,
	bare,
	parent,
	onClose,
	children,
}: {
	/** Its name, as assistive technology announces it. */
	label: string;
	/** The name in the browser tab when it differs from the stage label. */
	pageTitle?: string;
	/** Only the standalone route supplies a breadcrumb. A companion panel keeps the page heading with its chat. */
	navigation?: ReactNode;
	/** An `IconTile`, or another mark of what is shown. */
	icon: ReactNode;
	/** The visible name of the open item. */
	title: ReactNode;
	/** Add controls beside the heading or replace its visible text while renaming. */
	renderTitle?: (renderHeading: RenderStageHeading) => ReactNode;
	/** A quieter line under the title, such as who made it and when. */
	byline?: ReactNode;
	/** A quiet word after the title, such as whether what is shown is saved. */
	note?: ReactNode;
	/** Covering the whole window, on screens wider than a phone, where it already covers the page. */
	fullScreen?: { on: boolean; onExit: () => void };
	/** What is shown reaches the stage's edges, and leaves `STAGE_BODY_PADDING` around its own parts. */
	bare?: boolean;
	/** An action above the list, opposite Back on a phone. */
	actions?: ReactNode;
	/** Controls for what is shown, before Close, that take a row below the title where they don't fit beside it. */
	toolbar?: ReactNode;
	/** The view this one was opened from, when it is one level inside another. */
	parent?: StageParent;
	onClose: CloseStage;
	children: ReactNode;
}) {
	const { leave } = useLeave();
	const showSidebarToggle = navigation && !fullScreen?.on;
	const renderHeading: RenderStageHeading = (control) => (
		<Heading
			level={navigation ? 1 : 2}
			variant="subpage"
			size={navigation ? "sm" : undefined}
			aria-label={label}
			className={cn("min-w-0", !control && "truncate")}
		>
			{control ?? title}
		</Heading>
	);
	const keys = usePanelKeys<HTMLElement>(() => {
		if (fullScreen?.on) return fullScreen.onExit();
		return parent ? parent.onBack() : onClose();
	});
	return (
		<Surface
			as="section"
			aria-label={label}
			data-full-screen={fullScreen?.on || undefined}
			{...keys}
			className={cn(
				"group/stage flex min-h-0 min-w-0 flex-1 flex-col max-md:absolute max-md:inset-0 max-md:z-40",
				fullScreen?.on && "md:fixed md:inset-0 md:z-40",
			)}
		>
			<PageTitle title={pageTitle} />
			<header
				className={cn(
					"relative flex shrink-0 items-center gap-x-2 pr-3 pb-px pl-4 max-md:px-4 max-md:pt-safe-or-3 max-md:pb-2",
					navigation && "md:gap-x-3",
					toolbar
						? "min-h-14 flex-wrap md:min-h-(--shell-header-height)"
						: "h-(--shell-header-height) max-md:h-auto",
				)}
			>
				{showSidebarToggle && <SidebarToggle />}
				{parent && <StageBack parent={parent} />}
				{/* On a phone it covers the page it was opened from, so it goes back to it, as a phone's pages do. */}
				{!parent && (
					<div className="flex shrink-0 md:hidden">
						<PageBackLink
							compact
							label="Back"
							// Opened first, it is replaced, so Back from what shows does not return to it.
							onClick={() => leave(() => onClose({ replace: true }))}
						/>
					</div>
				)}
				{!parent && <span className="contents max-md:hidden">{icon}</span>}
				<Row
					gap={2.5}
					className={cn(
						"min-w-0",
						!navigation && "ms-1",
						// Beside a toolbar the title takes the spare width, by growing far more than it.
						toolbar ? "min-h-11 grow-999" : "flex-1",
					)}
				>
					{navigation}
					<Stack justify="center" className="min-w-0 flex-auto">
						<Row
							align="baseline"
							gap={2.5}
							className={toolbar ? TITLE_ROOM_BESIDE_TOOLBAR : "min-w-0"}
						>
							{renderTitle ? renderTitle(renderHeading) : renderHeading()}
							{note && (
								<Text size="xs" tone="muted" className="shrink-0">
									{note}
								</Text>
							)}
						</Row>
						{byline && (
							<Text
								as="p"
								size="xs"
								tone="muted"
								leading="auto"
								className={cn("truncate", toolbar && TITLE_ROOM_BESIDE_TOOLBAR)}
							>
								{byline}
							</Text>
						)}
					</Stack>
				</Row>
				{actions && <div className="md:hidden">{actions}</div>}
				<Row wrap gap={2} className={toolbar ? "min-h-11 flex-auto" : "contents"}>
					{toolbar}
					<StageClose onClose={() => onClose()} />
				</Row>
				<Separator className="absolute inset-x-0 bottom-0 max-md:hidden" />
			</header>
			<div className={cn("flex min-h-0 flex-1 flex-col", !bare && STAGE_BODY_PADDING)}>
				{actions && (
					<Row justify="end" className="mb-4 max-md:hidden">
						{actions}
					</Row>
				)}
				<StageFullScreen value={fullScreen?.on ?? false}>{children}</StageFullScreen>
			</div>
		</Surface>
	);
}
