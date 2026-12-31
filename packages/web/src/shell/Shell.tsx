import { Outlet } from "@tanstack/react-router";
import { cn } from "cn";
import { Schema } from "effect";
import { type ReactNode, Suspense, useLayoutEffect, useRef, useState } from "react";
import { usePanelRef } from "react-resizable-panels";
import { useAppBadge } from "@/lib/app-badge.ts";
import { readStoredJson, writeStored } from "@/lib/browser-storage.ts";
import { useWorkspaceEvents } from "@/lib/chat-events.ts";
import { useAttentionCounts } from "@/lib/chats.ts";
import { focusComposer } from "@/lib/focus-composer.ts";
import { matchesMedia, SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { useNotificationsInThisBrowser } from "@/lib/notifications.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import {
	HideSidebarProvider,
	SIDEBAR_OVER_PAGE,
	useRememberedSidebarOpen,
} from "@/lib/sidebar-open.tsx";
import { useVisibleHeight } from "@/lib/visible-height.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { SettingsLayout } from "@/screens/SettingsLayout.tsx";
import { MobileTabBar } from "@/shell/MobileTabBar.tsx";
import { NotificationsPrompt } from "@/shell/NotificationsPrompt.tsx";
import { PageTitle, WorkspaceTitle } from "@/shell/PageTitle.tsx";
import { SearchDialogProvider } from "@/shell/SearchDialog.tsx";
import { Sidebar, useNestedSidebarOpen } from "@/shell/Sidebar.tsx";
import { useSidebarOverPage } from "@/shell/sidebar-over-page.ts";
import { You } from "@/shell/You.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { keepFocusedFieldInView } from "@/ui/primitives/phone-fields.ts";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/primitives/resizable.tsx";
import { SidebarInset, SidebarProvider, useSidebar } from "@/ui/primitives/sidebar.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";

/**
 * The frame: the sidebar, then whatever the address shows beside it, or under
 * it where there is no room beside, below any bar asking for notifications, and
 * settings over it all while the address has them open. On a phone, the page
 * alone, over the tabs while it is one of
 * theirs, and settings over the page, under the tabs, while they are open.
 * At every width the page stays as it was beneath settings, out of reach until
 * they close.
 */
export function Shell() {
	useWorkspaceEvents();
	useNotificationsInThisBrowser();
	useVisibleHeight();
	const [sidebarOpen, setSidebarOpen] = useRememberedSidebarOpen();
	const { unreadForYou, waitingApprovals } = useAttentionCounts();
	const { workspace } = useWorkspace();
	const settings = useOpenSettings();
	const settingsContainer = useRef<HTMLDivElement>(null);
	const finalFocus = useRef<HTMLElement>(null);
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const title = { name: workspace?.name, count: unreadForYou + waitingApprovals };
	useAppBadge(title.count);

	// From a tablet up, settings are a dialog over the whole app; on a phone, pages over the page.
	const settingsOverPage = settings !== undefined && !phone;
	const settingsOverColumn = settings !== undefined && phone;
	const settingsPage = settings && (
		<WorkspaceTitle value={title}>
			{phone && settings.kind === "sections" ? (
				<You overPage />
			) : (
				<SettingsLayout
					page={settings}
					dialog={phone ? undefined : { container: settingsContainer, finalFocus }}
				/>
			)}
		</WorkspaceTitle>
	);
	return (
		<SearchDialogProvider>
			<SidebarProvider
				className="relative top-(--visible-top) h-visible min-h-0"
				open={sidebarOpen}
				onOpenChange={setSidebarOpen}
				inert={settingsOverPage}
				onFocusCapture={(event) => {
					// Menu items in portals disappear when they open Settings. Keep their trigger as the return target.
					if (!event.currentTarget.contains(event.target)) return;
					if (!settingsOverPage && event.target instanceof HTMLElement) {
						finalFocus.current = event.target;
					}
				}}
			>
				<HideSidebarProvider
					value={() => {
						if (!matchesMedia(SIDEBAR_OVER_PAGE)) setSidebarOpen(false);
					}}
				>
					<SidebarAndPage>
						{/* Relative, so `sr-only` text deep in a long list can't lengthen the page. */}
						<div
							ref={keepFocusedFieldInView}
							className="relative flex h-visible-page min-w-0 flex-col overflow-hidden"
						>
							<NotificationsPrompt />
							<div
								style={{ anchorName: PAGE_ANCHOR }}
								className="relative flex min-h-0 min-w-0 flex-1 md:overflow-hidden"
							>
								<div
									inert={settings !== undefined}
									aria-hidden={settings !== undefined || undefined}
									// Covered, it keeps what it lays over the app to itself, as a phone's
									// desktop viewer does, so settings cover it and the tabs stay over them.
									className={cn("flex min-h-0 min-w-0 flex-1", settingsOverColumn && "isolate")}
								>
									<WorkspaceTitle value={settings ? null : title}>
										<Suspense fallback={<PageTitle />}>
											<Outlet />
										</Suspense>
									</WorkspaceTitle>
								</div>
								{settingsOverColumn && (
									<Surface className="absolute inset-0 z-10 flex">{settingsPage}</Surface>
								)}
							</div>
							<MobileTabBar />
						</div>
					</SidebarAndPage>
				</HideSidebarProvider>
			</SidebarProvider>
			<div ref={settingsContainer} />
			{settingsOverPage && settingsPage}
		</SearchDialogProvider>
	);
}

/** The width of each of the sidebar's columns before a member drags it, and the narrowest and widest, in pixels. */
const COLUMN_WIDTH = { start: 240, min: 200, max: 320 };

/** The line between the sidebar's two columns, in pixels. */
const COLUMN_SEPARATOR_WIDTH = 1;

/** Where this device keeps the column width the member last dragged the sidebar to, in pixels. */
const COLUMN_WIDTH_KEY = "sugabots-sidebar-column-width";

/** Names the page's place, below any bar asking for notifications, for the sidebar to open over. */
const PAGE_ANCHOR = "--shell-page";

/**
 * The page with the sidebar beside it, in shadcn's Resizable: dragging the
 * line between them widens or narrows the sidebar's columns alike, so the first
 * keeps its width on a page without a second. The width is kept for next time
 * on this device. Dragged past its narrowest the sidebar folds away, as its
 * toggle folds it. Whether it is open is kept by the toggle's cookie.
 *
 * Where there is no room beside the page, the sidebar opens over it, below the
 * page's header, and its panel stays folded. On a phone, the page alone, as a
 * phone has its own home and tabs instead, so shadcn's phone sheet is never
 * drawn. The panels stay at every width, so neither the page nor the sidebar
 * is drawn afresh when the window crosses from one to the other.
 */
function SidebarAndPage({ children }: { children: ReactNode }) {
	const { open: openBeside, setOpen, openMobile, setOpenMobile, isMobile } = useSidebar();
	const overPage = useMediaQuery(SIDEBAR_OVER_PAGE);
	// The provider keeps its mobile state in memory and only saves the desktop setting.
	const open = overPage ? openMobile : openBeside;
	useLayoutEffect(() => {
		if (!overPage) setOpenMobile(false);
	}, [overPage, setOpenMobile]);
	const beside = !isMobile && !overPage;
	const shown = open && beside;
	const columns = useNestedSidebarOpen() ? 2 : 1;
	const panel = usePanelRef();
	const sidebar = useRef<HTMLDivElement>(null);
	const page = useRef<HTMLElement>(null);
	const closeOnChoice = useSidebarOverPage({
		open: open && overPage,
		setOpen: setOpenMobile,
		sidebar,
		page,
	});
	function focusPage() {
		if (openMobile) setOpenMobile(false);
		const main = page.current;
		if (main && !focusComposer(main)) main.focus();
	}
	// Folded from the start when it will be, as shadcn's `isMobile` is false until after the first paint
	// and the page beside it shouldn't lay itself out narrower meanwhile.
	const [startsShown] = useState(
		() => open && matchesMedia(SIDE_BY_SIDE) && !matchesMedia(SIDEBAR_OVER_PAGE),
	);
	// The panel's new limits reach its group in a second pass before paint, so the width that needs them waits for it.
	const [limitedTo, setLimitedTo] = useState(columns);
	useLayoutEffect(() => setLimitedTo(columns), [columns]);
	// Before paint, so a sidebar left folded doesn't show open for a frame. Opened at the width kept,
	// rather than whatever the panel last had, which a fold in an earlier visit leaves unknown.
	useLayoutEffect(() => {
		if (shown) panel.current?.resize(sidebarWidth(limitedTo, readColumnWidth()));
		else panel.current?.collapse();
	}, [shown, limitedTo, panel]);
	const panels = (
		<ResizablePanelGroup
			// With no line to drag nothing resizes; left on, the library still takes touches near a panel's edge as a drag.
			disabled={!beside}
			onLayoutChanged={(_layout, meta) => {
				if (!meta.isUserInteraction || !panel.current) return;
				const folded = panel.current.isCollapsed();
				if (folded === open) setOpen(!folded);
				if (folded) return;
				const width = columnWidth(columns, panel.current.getSize().inPixels);
				writeStored(COLUMN_WIDTH_KEY, String(Math.round(width)));
			}}
		>
			<ResizablePanel
				id="sidebar"
				panelRef={panel}
				collapsible
				// At zero width the panel's scroll container must leave the tab order along with its links.
				inert={!open || isMobile}
				onClick={closeOnChoice}
				defaultSize={startsShown ? sidebarWidth(columns, readColumnWidth()) : 0}
				minSize={sidebarWidth(columns, COLUMN_WIDTH.min)}
				maxSize={sidebarWidth(columns, COLUMN_WIDTH.max)}
				groupResizeBehavior="preserve-pixel-size"
			>
				{!isMobile && (
					<div
						ref={sidebar}
						tabIndex={-1}
						style={
							overPage
								? {
										width: sidebarWidth(columns, COLUMN_WIDTH.start),
										// Without anchors, the fallback leaves out the bar asking for notifications.
										top: `calc(anchor(${PAGE_ANCHOR} top) + var(--shell-header-height))`,
									}
								: undefined
						}
						// Over the page's own panels, which reach `z-40`. Neither the panel nor its group is
						// positioned, so it is placed in, and cut off by, the whole app.
						className={
							overPage
								? cn(
										"absolute top-(--shell-header-height) bottom-0 left-0 z-50",
										!open && "invisible",
									)
								: "h-full"
						}
					>
						<Surface variant={overPage ? "floating" : "background"} className="h-full">
							<Sidebar onFocusPage={focusPage} />
						</Surface>
					</div>
				)}
			</ResizablePanel>
			{beside && <ResizableHandle aria-label="Sidebar width" />}
			<ResizablePanel id="page">
				<SidebarInset ref={page} tabIndex={-1}>
					{children}
				</SidebarInset>
			</ResizablePanel>
		</ResizablePanelGroup>
	);

	return (
		<>
			<Button className="absolute top-2 left-2 z-50 not-focus:sr-only" onClick={focusPage}>
				Skip navigation
			</Button>
			{panels}
		</>
	);
}

/** The width of a sidebar of `columns` columns, each `column` pixels wide. */
function sidebarWidth(columns: number, column: number): number {
	return columns * column + (columns - 1) * COLUMN_SEPARATOR_WIDTH;
}

/** The width of each column in a sidebar `sidebar` pixels wide. */
function columnWidth(columns: number, sidebar: number): number {
	return (sidebar - (columns - 1) * COLUMN_SEPARATOR_WIDTH) / columns;
}

/** The column width the member last dragged the sidebar to on this device, kept within what it can be dragged to. */
function readColumnWidth(): number {
	const stored = readStoredJson(COLUMN_WIDTH_KEY, Schema.Finite, COLUMN_WIDTH.start);
	return Math.min(COLUMN_WIDTH.max, Math.max(COLUMN_WIDTH.min, stored));
}

/** The chat column: everything to the right of the sidebar and any list beside it. */
export function Panes({ children }: { children: ReactNode }) {
	return <Surface className="relative flex min-w-0 flex-1 flex-col">{children}</Surface>;
}
