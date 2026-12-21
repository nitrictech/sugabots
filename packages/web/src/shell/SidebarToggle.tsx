import { Bell } from "@nitric/suga-icons";
import { Link, useMatchRoute } from "@tanstack/react-router";
import { useAttentionCounts } from "@/lib/chats.ts";
import { approvalsLink } from "@/lib/links.ts";
import { useInShell } from "@/lib/sidebar-open.tsx";
import { ApprovalsBadge } from "@/shell/ApprovalsBadge.tsx";
import { useNestedSidebarOpen } from "@/shell/Sidebar.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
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
	const { isMobile, open } = useSidebar();
	if (isMobile) return null;
	return (
		<Row gap={1.5} className="shrink-0">
			<Tooltip>
				<TooltipTrigger render={<SidebarTrigger className="-ml-1" aria-expanded={open} />} />
				<TooltipContent side="bottom">
					{open ? "Collapse sidebar" : "Expand sidebar"}
				</TooltipContent>
			</Tooltip>
			{!open && <FoldedSidebarApprovals />}
			<Separator orientation="vertical" className="data-vertical:h-4 data-vertical:self-auto" />
		</Row>
	);
}

/** A folded workspace sidebar disappears. A bot or project keeps its bell on the rail. */
function FoldedSidebarApprovals() {
	const matchRoute = useMatchRoute();
	const hasRail = useNestedSidebarOpen();
	const { waitingApprovals } = useAttentionCounts();
	if (hasRail || matchRoute({ to: "/$workspace/approvals" })) return null;
	return (
		<Link {...approvalsLink()} className={buttonVariants({ variant: "ghost" })}>
			<Bell />
			Approvals
			<ApprovalsBadge waiting={waitingApprovals} />
		</Link>
	);
}
