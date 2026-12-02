import { Outlet } from "@tanstack/react-router";
import { cn } from "cn";
import {
	createContext,
	type ReactNode,
	Suspense,
	use,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useAppBadge } from "@/lib/app-badge.ts";
import { useWorkspaceEvents } from "@/lib/chat-events.ts";
import { useAttentionCounts } from "@/lib/chats.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { useNotificationsInThisBrowser } from "@/lib/notifications.ts";
import { useOpenSettings } from "@/lib/open-settings.ts";
import { SidebarHidingProvider, useSidebarHidingState } from "@/lib/sidebar-hidden.tsx";
import { useVisibleHeight } from "@/lib/visible-height.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { SettingsLayout } from "@/screens/SettingsLayout.tsx";
import { MobileTabBar } from "@/shell/MobileTabBar.tsx";
import { NotificationsPrompt } from "@/shell/NotificationsPrompt.tsx";
import { SearchDialogProvider } from "@/shell/SearchDialog.tsx";
import { Sidebar } from "@/shell/Sidebar.tsx";
import { SlidingSidebar } from "@/shell/SlidingSidebar.tsx";
import { Splash } from "@/shell/Splash.tsx";

const APP_NAME = "Sugabots";

const FirstPagePending = createContext<((pending: boolean) => void) | undefined>(undefined);

/** Keeps the first frame waiting while the page that decides the sidebar's position is loading. */
export function PendingPage() {
	const setPending = use(FirstPagePending);
	useLayoutEffect(() => {
		setPending?.(true);
		return () => setPending?.(false);
	}, [setPending]);
	return null;
}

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
	const sidebarHiding = useSidebarHidingState();
	const { unreadForYou, waitingApprovals } = useAttentionCounts();
	const { workspace } = useWorkspace();
	const settings = useOpenSettings();
	const settingsContainer = useRef<HTMLDivElement>(null);
	const finalFocus = useRef<HTMLElement>(null);
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const [frameOpen, setFrameOpen] = useState(!sidebarHiding.hidden || phone);
	const [pagePending, setPagePending] = useState<boolean>();
	// A put-away sidebar needs the first page's header. Give the page a layout pass
	// to register it or say it is loading before mounting the sliding sidebar.
	useLayoutEffect(() => {
		if (!frameOpen) setPagePending((pending) => pending ?? false);
	}, [frameOpen]);
	if (!frameOpen && pagePending === false) setFrameOpen(true);
	useAppBadge(
		unreadForYou + waitingApprovals,
		workspace ? `${APP_NAME} | ${workspace.name}` : APP_NAME,
	);

	// From a tablet up, settings are a dialog over the whole app; on a phone, pages over the page.
	const settingsOverPage = settings !== undefined && !phone;
	const settingsOverColumn = settings !== undefined && phone;
	// Relative, so `sr-only` text deep in a long list can't lengthen the page.
	return (
		<SearchDialogProvider>
			{!frameOpen && <Splash />}
			<div
				hidden={!frameOpen}
				inert={settingsOverPage}
				onFocusCapture={(event) => {
					if (!settingsOverPage && event.target instanceof HTMLElement) {
						finalFocus.current = event.target;
					}
				}}
				className="relative flex h-visible min-w-0 flex-col overflow-hidden bg-background md:bg-rail"
			>
				<NotificationsPrompt />
				<SidebarHidingProvider value={sidebarHiding}>
					<div className="relative flex min-h-0 min-w-0 flex-1">
						{frameOpen && (
							<SlidingSidebar hiding={sidebarHiding}>
								<Sidebar
									// Peeking over a chat, it is only borrowed, so it keeps the width it has.
									resizable={!(sidebarHiding.hidden && sidebarHiding.chatShowing)}
									onHide={sidebarHiding.chatShowing ? sidebarHiding.hide : undefined}
								/>
							</SlidingSidebar>
						)}
						<div className="relative flex min-h-0 min-w-0 flex-1 md:overflow-hidden md:border-border md:border-l md:bg-background">
							<div
								inert={settings !== undefined}
								aria-hidden={settings !== undefined || undefined}
								// Covered, it keeps what it lays over the app to itself, as a phone's
								// desktop viewer does, so settings cover it and the tabs stay over them.
								className={cn("flex min-h-0 min-w-0 flex-1", settingsOverColumn && "isolate")}
							>
								<FirstPagePending value={frameOpen ? undefined : setPagePending}>
									<Suspense fallback={<PendingPage />}>
										<Outlet />
									</Suspense>
								</FirstPagePending>
							</div>
							{settingsOverColumn && <SettingsLayout page={settings} />}
						</div>
					</div>
				</SidebarHidingProvider>
				<MobileTabBar />
			</div>
			<div ref={settingsContainer} />
			{frameOpen && settingsOverPage && (
				<SettingsLayout page={settings} dialog={{ container: settingsContainer, finalFocus }} />
			)}
		</SearchDialogProvider>
	);
}

/** The chat column: everything to the right of the sidebar and any list beside it. */
export function Panes({ children }: { children: ReactNode }) {
	return <main className="relative flex min-w-0 flex-1 flex-col bg-background">{children}</main>;
}
