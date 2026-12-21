import { Outlet } from "@tanstack/react-router";
import { cn } from "cn";
import { Schema } from "effect";
import { type ReactNode, Suspense, useLayoutEffect, useRef, useState } from "react";
import { usePanelRef } from "react-resizable-panels";
import { useAppBadge } from "@/lib/app-badge.ts";
import { readStoredJson, writeStored } from "@/lib/browser-storage.ts";
import { useWorkspaceEvents } from "@/lib/chat-events.ts";
import { useAttentionCounts } from "@/lib/chats.ts";
import { matchesMedia, SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { useNotificationsInThisBrowser } from "@/lib/notifications.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { HideSidebarProvider, useRememberedSidebarOpen } from "@/lib/sidebar-open.tsx";
import { useVisibleHeight } from "@/lib/visible-height.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { SettingsLayout } from "@/screens/SettingsLayout.tsx";
import { MobileTabBar } from "@/shell/MobileTabBar.tsx";
import { NotificationsPrompt } from "@/shell/NotificationsPrompt.tsx";
import { PageTitle, WorkspaceTitle } from "@/shell/PageTitle.tsx";
import { SearchDialogProvider } from "@/shell/SearchDialog.tsx";
import { Sidebar, useNestedSidebarOpen } from "@/shell/Sidebar.tsx";
import { keepFocusedFieldInView } from "@/ui/primitives/phone-fields.ts";
import {
	ResizableHandle,
	ResizablePanel,
	ResizablePanelGroup,
} from "@/ui/primitives/resizable.tsx";
import { SidebarInset, SidebarProvider, useSidebar } from "@/ui/primitives/sidebar.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";

/**
 * The frame: the sidebar, then whatever the address shows beside it, under any
 * bar asking for notifications, and settings over it all while the address
 * has them open. On a phone, the page alone, over the tabs while it is one of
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
			<SettingsLayout
				page={settings}
				dialog={phone ? undefined : { container: settingsContainer, finalFocus }}
			/>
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
				<HideSidebarProvider value={() => setSidebarOpen(false)}>
					<SidebarBeside>
						<SidebarInset>
							{/* Relative, so `sr-only` text deep in a long list can't lengthen the page. */}
							<div
								ref={keepFocusedFieldInView}
								className="relative flex h-visible-page min-w-0 flex-col overflow-hidden"
							>
								<NotificationsPrompt />
								<div className="relative flex min-h-0 min-w-0 flex-1 md:overflow-hidden">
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
									{settingsOverColumn && settingsPage}
								</div>
								<MobileTabBar />
							</div>
						</SidebarInset>
					</SidebarBeside>
				</HideSidebarProvider>
			</SidebarProvider>
			<div ref={settingsContainer} />
			{settingsOverPage && settingsPage}
		</SearchDialogProvider>
	);
}

/** The sidebar's width before a member drags it, and the narrowest and widest they can drag it to, in pixels. */
const SIDEBAR_WIDTH = { start: 300, min: 220, max: 480 };

/** Where this device keeps the width the member last dragged the sidebar to, in pixels. */
const SIDEBAR_WIDTH_KEY = "sugabots-sidebar-width";

/**
 * The page with the sidebar beside it, in shadcn's Resizable: dragging the
 * line between them widens or narrows the sidebar, and the width is kept for
 * next time on this device. Dragged past its narrowest it folds away, as the
 * sidebar's toggle folds it; on a bot's or project's pages it folds to the
 * icon rail, as shadcn's nested sidebars (its sidebar-09 block) do. Whether it
 * is open is kept by the toggle's cookie. On a phone, the page alone, as a
 * phone has its own home and tabs instead, so shadcn's phone sheet is never
 * drawn; the panels stay, so the page isn't drawn afresh when the window
 * crosses that width.
 */
function SidebarBeside({ children }: { children: ReactNode }) {
	const { open, setOpen, isMobile } = useSidebar();
	const hasRail = useNestedSidebarOpen() && !isMobile;
	const sidebar = usePanelRef();
	const shown = open && !isMobile;
	// Folded from the start when it will be, as shadcn's `isMobile` is false until after the first paint
	// and the page beside it shouldn't lay itself out narrower meanwhile.
	const [startsShown] = useState(() => open && matchesMedia(SIDE_BY_SIDE));
	// Before paint, so a sidebar left folded doesn't show open for a frame. Opened at the width kept,
	// rather than whatever the panel last had, which a fold in an earlier visit leaves unknown.
	useLayoutEffect(() => {
		const panel = sidebar.current;
		if (!panel) return;
		if (!shown) panel.collapse();
		else if (panel.isCollapsed()) panel.resize(readSidebarWidth());
	}, [shown, sidebar]);
	return (
		<ResizablePanelGroup
			// On a phone nothing resizes; left on, the library still takes touches near a panel's edge as a drag.
			disabled={isMobile}
			onLayoutChanged={(_layout, meta) => {
				const panel = sidebar.current;
				if (!meta.isUserInteraction || !panel) return;
				const folded = panel.isCollapsed();
				if (folded === open) setOpen(!folded);
				if (!folded) writeStored(SIDEBAR_WIDTH_KEY, String(Math.round(panel.getSize().inPixels)));
			}}
		>
			<ResizablePanel
				id="sidebar"
				panelRef={sidebar}
				collapsible
				// shadcn's `--sidebar-width-icon`; the rail's 1px border past it gives way to the line beside it.
				collapsedSize={hasRail ? "3rem" : 0}
				// At zero width the panel's scroll container must leave the tab order along with its links.
				inert={!shown && !hasRail}
				defaultSize={startsShown ? readSidebarWidth() : 0}
				minSize={SIDEBAR_WIDTH.min}
				maxSize={SIDEBAR_WIDTH.max}
				groupResizeBehavior="preserve-pixel-size"
			>
				{!isMobile && <Sidebar />}
			</ResizablePanel>
			{!isMobile && <ResizableHandle aria-label="Sidebar width" />}
			<ResizablePanel id="page">{children}</ResizablePanel>
		</ResizablePanelGroup>
	);
}

/** The width the member last dragged the sidebar to on this device, kept within what it can be dragged to. */
function readSidebarWidth(): number {
	const stored = readStoredJson(SIDEBAR_WIDTH_KEY, Schema.Number, SIDEBAR_WIDTH.start);
	return Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, stored));
}

/** The chat column: everything to the right of the sidebar and any list beside it. */
export function Panes({ children }: { children: ReactNode }) {
	return <Surface className="relative flex min-w-0 flex-1 flex-col">{children}</Surface>;
}
