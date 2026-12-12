import { useInShell } from "@/lib/sidebar-open.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { SidebarTrigger, useSidebar } from "@/ui/primitives/sidebar.tsx";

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
	const { isMobile } = useSidebar();
	if (isMobile) return null;
	return (
		<>
			<SidebarTrigger className="-ml-1" />
			<Separator
				orientation="vertical"
				className="mr-2 data-vertical:h-4 data-vertical:self-auto"
			/>
		</>
	);
}
