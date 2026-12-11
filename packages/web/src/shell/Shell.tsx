import { Outlet } from "@tanstack/react-router";
import { cn } from "cn";
import { type CSSProperties, type ReactNode, Suspense, useRef } from "react";
import { useAppBadge } from "@/lib/app-badge.ts";
import { useWorkspaceEvents } from "@/lib/chat-events.ts";
import { useAttentionCounts } from "@/lib/chats.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { useNotificationsInThisBrowser } from "@/lib/notifications.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { HideSidebarProvider, useRememberedSidebarOpen } from "@/lib/sidebar-open.tsx";
import { useVisibleHeight } from "@/lib/visible-height.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { SettingsLayout } from "@/screens/SettingsLayout.tsx";
import { MobileTabBar } from "@/shell/MobileTabBar.tsx";
import { NotificationsPrompt } from "@/shell/NotificationsPrompt.tsx";
import { SearchDialogProvider } from "@/shell/SearchDialog.tsx";
import { Sidebar, useNestedSidebarOpen } from "@/shell/Sidebar.tsx";
import { SidebarInset, SidebarProvider } from "@/ui/sidebar.tsx";

const APP_NAME = "Sugabots";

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
	const nestedSidebarOpen = useNestedSidebarOpen();
	const { unreadForYou, waitingApprovals } = useAttentionCounts();
	const { workspace } = useWorkspace();
	const settings = useOpenSettings();
	const settingsContainer = useRef<HTMLDivElement>(null);
	const finalFocus = useRef<HTMLElement>(null);
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	useAppBadge(
		unreadForYou + waitingApprovals,
		workspace ? `${APP_NAME} | ${workspace.name}` : APP_NAME,
	);

	// From a tablet up, settings are a dialog over the whole app; on a phone, pages over the page.
	const settingsOverPage = settings !== undefined && !phone;
	const settingsOverColumn = settings !== undefined && phone;
	return (
		<SearchDialogProvider>
			<SidebarProvider
				open={sidebarOpen}
				onOpenChange={setSidebarOpen}
				// As shadcn's nested sidebars (its sidebar-09 block) widen it, for the rail and the bot's or project's sidebar.
				style={nestedSidebarOpen ? ({ "--sidebar-width": "350px" } as CSSProperties) : undefined}
				inert={settingsOverPage}
				onFocusCapture={(event) => {
					if (!settingsOverPage && event.target instanceof HTMLElement) {
						finalFocus.current = event.target;
					}
				}}
			>
				<HideSidebarProvider value={() => setSidebarOpen(false)}>
					<Sidebar />
					<SidebarInset>
						{/* Relative, so `sr-only` text deep in a long list can't lengthen the page. */}
						<div className="relative flex h-visible min-w-0 flex-col overflow-hidden">
							<NotificationsPrompt />
							<div className="relative flex min-h-0 min-w-0 flex-1 md:overflow-hidden">
								<div
									inert={settings !== undefined}
									aria-hidden={settings !== undefined || undefined}
									// Covered, it keeps what it lays over the app to itself, as a phone's
									// desktop viewer does, so settings cover it and the tabs stay over them.
									className={cn("flex min-h-0 min-w-0 flex-1", settingsOverColumn && "isolate")}
								>
									<Suspense fallback={null}>
										<Outlet />
									</Suspense>
								</div>
								{settingsOverColumn && <SettingsLayout page={settings} />}
							</div>
							<MobileTabBar />
						</div>
					</SidebarInset>
				</HideSidebarProvider>
			</SidebarProvider>
			<div ref={settingsContainer} />
			{settingsOverPage && (
				<SettingsLayout page={settings} dialog={{ container: settingsContainer, finalFocus }} />
			)}
		</SearchDialogProvider>
	);
}

/** The chat column: everything to the right of the sidebar and any list beside it. */
export function Panes({ children }: { children: ReactNode }) {
	return <div className="relative flex min-w-0 flex-1 flex-col bg-background">{children}</div>;
}
