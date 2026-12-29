import { Pin, PinOff } from "@nitric/suga-icons";
import { cn } from "cn";
import { type ComponentProps, type ReactElement, type ReactNode, useId } from "react";
import { approvalsLink } from "@/lib/links.ts";
import { ownerName, type ResourceOwner } from "@/lib/resource-owner.tsx";
import type { SidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";
import { backToOwner, HeaderBack } from "@/screens/ChatHeader.tsx";
import {
	Breadcrumb,
	CrumbLink,
	type OWNER_PAGE_LABELS,
	OwnerCrumb,
	OwnerPageCrumb,
} from "@/shell/BotCrumb.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { SidebarToggle } from "@/shell/SidebarToggle.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Item } from "@/ui/primitives/item.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { type PageAddAction, PageAddButton } from "@/ui/primitives/page-actions.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** One location supplies both the wide trail and the fallback destination for Back. */
type PagePlace =
	| { kind: "tab" }
	| { kind: "homeChild" }
	| { kind: "approval" }
	| { kind: "owner"; owner: ResourceOwner; under?: keyof typeof OWNER_PAGE_LABELS };

type PageHeaderProps = {
	title: string;
	actions?: ReactNode;
} & ({ place: PagePlace; back?: never } | { place?: never; back: ReactElement });

function pageNavigation(place: PagePlace, current?: string) {
	switch (place.kind) {
		case "tab":
			return {};
		case "homeChild":
			return { back: <HeaderBack back={{ to: "home" }} /> };
		case "approval":
			return {
				back: <HeaderBack back={{ to: "approvals" }} />,
				trail: (
					<Breadcrumb current={current}>
						<CrumbLink {...approvalsLink()}>Approvals</CrumbLink>
					</Breadcrumb>
				),
			};
		case "owner": {
			const { owner, under } = place;
			return {
				back: (
					<HeaderBack back={under ? { to: "ownerPage", owner, page: under } : backToOwner(owner)} />
				),
				trail: under ? (
					<OwnerPageCrumb owner={owner} page={under} current={current} />
				) : (
					<Breadcrumb current={current}>
						<OwnerCrumb owner={owner} />
					</Breadcrumb>
				),
			};
		}
	}
}

/** An empty state in place of the whole page, so its heading also names the browser tab. */
export function EmptyPage(props: ComponentProps<typeof EmptyState> & { title: string }) {
	return (
		<>
			<PageTitle title={props.title} />
			<EmptyState {...props} />
		</>
	);
}

/** Navigation stays in place while the title and content scroll together. */
export function Page({
	label,
	loading,
	empty,
	hidden,
	children,
	...header
}: PageHeaderProps & {
	/**
	 * Its name for a screen reader, when its title alone is another landmark's
	 * too, as a project's Bots is the icon rail's: "Revenue's bots".
	 */
	label?: string;
	/** The first request is still deciding between a list and an empty page. */
	loading?: boolean;
	/** Only for a collection with no items. Keep the regular title when a filter has no matches. */
	empty?:
		| false
		| {
				title: string;
				icon: ReactNode;
				description?: ReactNode;
				actions?: ReactNode;
		  };
	/** Preserve the list’s filter and scroll position while a local step is open. */
	hidden?: boolean;
	children: ReactNode;
}) {
	const loadingLabel = loading && `Loading ${header.title.toLowerCase()}`;
	return (
		<section
			aria-label={label ?? header.title}
			hidden={hidden}
			className="flex min-h-0 min-w-0 flex-1 flex-col"
		>
			{!hidden && <PageHeader {...header} />}
			<div className="tab-bar-clearance min-h-0 flex-1 overflow-y-auto md:scroll-gutter-centered">
				{loadingLabel && (
					<Text
						as="div"
						data-page-loading=""
						role="status"
						aria-label={loadingLabel}
						size="xs"
						tone="muted"
						className="grid min-h-above-tab-bar place-items-center"
					>
						{loadingLabel}…
					</Text>
				)}
				{/* Keep the lists mounted so their requests can finish in parallel. */}
				<div
					hidden={loading}
					className="mx-auto flex min-h-above-tab-bar w-full max-w-3xl flex-col pt-6"
				>
					{!empty && (
						<div className="px-4">
							<Heading level={1} variant="page" className="wrap-anywhere">
								{header.title}
							</Heading>
						</div>
					)}
					{children}
					{empty && (
						<EmptyState
							page="directory"
							title={empty.title}
							icon={empty.icon}
							actions={empty.actions}
						>
							{empty.description}
						</EmptyState>
					)}
				</div>
			</div>
		</section>
	);
}

type DirectoryAdd = PageAddAction & {
	label: string;
	/** Let a picker or menu supply its choices around the trigger. */
	wrap?: (trigger: ReactElement<{ children?: ReactNode }>) => ReactNode;
};

/** A first item is created from the empty state. Otherwise use the desktop toolbar or phone header. */
export function DirectoryPage({
	add,
	empty,
	toolbar,
	children,
	...page
}: ComponentProps<typeof Page> & {
	actions?: never;
	loading: boolean;
	add?: DirectoryAdd | false;
	toolbar?: ReactNode;
}) {
	let actions: ReactNode;
	if (!page.loading && add) {
		const { label, wrap, ...props } = add;
		const trigger = (
			<PageAddButton {...props} empty={!!empty}>
				{label}
			</PageAddButton>
		);
		actions = wrap ? wrap(trigger) : trigger;
	}
	if (empty) {
		if (empty.actions)
			actions = (
				<>
					{actions}
					{empty.actions}
				</>
			);
		return (
			<Page {...page} empty={{ ...empty, actions }}>
				<div className="px-4">{children}</div>
			</Page>
		);
	}
	return (
		<Page {...page} actions={actions && <div className="md:hidden">{actions}</div>}>
			<DirectoryBody>
				<DirectoryToolbar actions={actions}>{toolbar}</DirectoryToolbar>
				{children}
			</DirectoryBody>
		</Page>
	);
}

/** Keep the desktop action next to the list controls. The phone header has its own trigger. */
export function DirectoryToolbar({
	actions,
	children,
}: {
	actions?: ReactNode;
	children?: ReactNode;
}) {
	if (!children && !actions) return null;
	return (
		<Row
			role="group"
			aria-label="List controls"
			gap={3}
			justify="end"
			className={cn(!children && "max-md:hidden")}
		>
			{children && (
				<div ref={focusFilterFromLink} className="min-w-0 flex-1">
					{children}
				</div>
			)}
			{actions && <div className="max-md:hidden">{actions}</div>}
		</Row>
	);
}

/** A keyboard user who chose Browse should not have to Tab through the remaining shortcuts. */
function focusFilterFromLink(controls: HTMLDivElement | null) {
	const link = document.activeElement;
	if (
		!controls ||
		!(link instanceof HTMLAnchorElement) ||
		link.hash ||
		!link.matches(":focus-visible")
	)
		return;
	controls.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
}

/** Space the controls and list groups below the page title. */
export function DirectoryBody({ children }: { children: ReactNode }) {
	return <div className="flex flex-1 flex-col gap-6 px-4 pt-4 pb-12">{children}</div>;
}

/** A named group of destinations, or an ungrouped list when the page already names it. */
export function DirectoryGroup({ heading, children }: { heading?: string; children: ReactNode }) {
	const headingId = useId();
	return (
		<Stack gap={1.5}>
			{heading && (
				<Row gap={3}>
					<Heading level={2} variant="section" id={headingId} className="min-w-0 wrap-anywhere">
						{heading}
					</Heading>
					<Separator aria-hidden className="min-w-0 flex-1" />
				</Row>
			)}
			<ul aria-labelledby={heading && headingId} className="flex flex-col gap-1">
				{children}
			</ul>
		</Stack>
	);
}

/** The same personal shortcut as Pin in the sidebar's project or bot menu. */
export function DirectoryPin({
	owner,
	shortcuts,
}: {
	owner: ResourceOwner;
	shortcuts: SidebarShortcuts;
}) {
	const pinned = shortcuts.isPinned(owner);
	return (
		<IconButton
			label={pinned ? `Unpin ${ownerName(owner)}` : `Pin ${ownerName(owner)} to Home`}
			size="icon-lg"
			variant={pinned ? "secondary" : "ghost"}
			disabled={shortcuts.saving}
			onClick={() => shortcuts.togglePin(owner)}
		>
			{pinned ? <PinOff /> : <Pin />}
		</IconButton>
	);
}

/** A destination and any separate controls that act on it, such as Join or Pin. */
export function DirectoryRow({
	icon,
	name,
	details,
	status,
	actions,
	error,
	render,
	...labels
}: {
	icon?: ReactNode;
	name: ReactNode;
	details?: ReactNode;
	status?: ReactNode;
	actions?: ReactNode;
	/** Announced separately from the row's link or button. */
	error?: string;
	render?: ComponentProps<typeof Item>["render"];
} & Pick<ComponentProps<typeof Item>, "aria-label" | "aria-describedby">) {
	const nameId = useId();
	return (
		<li aria-labelledby={nameId} className="min-w-0">
			<Row gap={2}>
				<Item size="xs" render={render} {...labels} className="min-h-11 min-w-0 flex-1 flex-nowrap">
					{icon}
					<span className="flex min-w-0 flex-1 flex-col gap-0.5">
						<Text id={nameId} size="sm" weight="medium" align="start" className="wrap-anywhere">
							{name}
						</Text>
						{details && (
							<Text tone="muted" size="xs" align="start" className="wrap-anywhere">
								{details}
							</Text>
						)}
					</span>
					{status}
				</Item>
				{actions}
			</Row>
			{error && <Alert variant="destructive">{error}</Alert>}
		</li>
	);
}

/** Only compact views without a separate content heading put their title in the bar. */
export function PageHeader({
	title,
	place,
	back,
	actions,
	compact,
}: PageHeaderProps & { compact?: boolean }) {
	const tab = place?.kind === "tab";
	const navigation = place && pageNavigation(place, compact ? undefined : title);
	return (
		<header className="relative flex shrink-0">
			<PageTitle title={title} />
			<div
				className={cn(
					"flex h-14 min-w-0 flex-1 items-center gap-3 px-4 pb-px",
					actions && "max-w-page-header",
					"max-md:h-auto max-md:pt-safe-or-3 max-md:pb-2",
					tab ? "max-md:gap-0.5 max-md:pr-2" : "max-md:gap-2",
				)}
			>
				<SidebarToggle />
				{back ? <div className="flex min-w-0 max-w-2/5">{back}</div> : navigation?.back}
				<Row gap={1.5} className="min-w-0 flex-1">
					{navigation?.trail}
					{compact && (
						<Heading
							level={1}
							variant={tab ? "page" : "subpage"}
							size={navigation?.trail ? "sm" : undefined}
							className="min-w-0 flex-auto truncate"
						>
							<Tooltip>
								<TooltipTrigger render={<span />}>{title}</TooltipTrigger>
								<TooltipContent side="bottom">{title}</TooltipContent>
							</Tooltip>
						</Heading>
					)}
				</Row>
				{actions}
				{/* With no action, room as wide as one, so the title stays centered. */}
				{compact && !tab && !actions && <span aria-hidden className="size-11 shrink-0 md:hidden" />}
			</div>
			{/* Over the header's last pixel of padding, where a bottom border would sit. */}
			<Separator className="absolute inset-x-0 bottom-0 max-md:hidden" />
		</header>
	);
}
