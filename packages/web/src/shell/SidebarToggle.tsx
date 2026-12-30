import { Bell, PanelLeft } from "@nitric/suga-icons";
import { Link } from "@tanstack/react-router";
import { useAttentionCounts } from "@/lib/chats.ts";
import { approvalsLink } from "@/lib/links.ts";
import { useMediaQuery } from "@/lib/media.ts";
import { SIDEBAR_OVER_PAGE, useInShell } from "@/lib/sidebar-open.tsx";
import { ApprovalsBadge } from "@/shell/ApprovalsBadge.tsx";
import { useNestedSidebarOpen } from "@/shell/Sidebar.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { SidebarTrigger, useSidebar } from "@/ui/primitives/sidebar.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";

/**
 * The start of a page's header from a tablet up: the button that puts the
 * sidebar away and brings it back, as shadcn's sidebar blocks lead their
 * headers. A phone has its tabs instead, and a page alone in a story or test has no sidebar.
 */
export function SidebarToggle() {
	if (!useInShell()) return null;
	return <ShellSidebarToggle />;
}

function ShellSidebarToggle() {
	const { isMobile, open: openBeside, openMobile, setOpenMobile } = useSidebar();
	const overPage = useMediaQuery(SIDEBAR_OVER_PAGE);
	if (isMobile) return null;
	const open = overPage ? openMobile : openBeside;
	const triggerProps = {
		"aria-expanded": open,
		size: overPage ? "icon-lg" : "icon-xs",
		className: "-ml-0.5 mr-0.5 [&_svg]:size-4!",
	} as const;
	// SidebarTrigger would also save a tablet's temporary choice as the desktop preference.
	const trigger = overPage ? (
		<Button
			{...triggerProps}
			data-sidebar="trigger"
			aria-label="Toggle Sidebar"
			variant="ghost"
			onClick={() => setOpenMobile(!open)}
		>
			<PanelLeft />
		</Button>
	) : (
		<SidebarTrigger {...triggerProps} />
	);
	return (
		<Row gap={1.5} className="shrink-0">
			<Tooltip>
				<TooltipTrigger render={trigger} />
				<TooltipContent side="bottom">
					{open ? "Collapse sidebar" : "Expand sidebar"}
				</TooltipContent>
			</Tooltip>
			{!open && <FoldedSidebarApprovals />}
			<Separator orientation="vertical" className="data-vertical:h-4 data-vertical:self-auto" />
		</Row>
	);
}

/**
 * The way to Approvals from a workspace page while the sidebar is folded. On
 * Approvals it leads nowhere new, and a bot's or project's header needs the room.
 */
function FoldedSidebarApprovals() {
	const hasSecondColumn = useNestedSidebarOpen();
	const { waitingApprovals } = useAttentionCounts();
	if (hasSecondColumn) return null;
	return (
		<Link {...approvalsLink()} className={buttonVariants({ variant: "ghost" })}>
			<Bell />
			Approvals
			<ApprovalsBadge waiting={waitingApprovals} />
		</Link>
	);
}
