import { Search20, SquarePen } from "@nitric/suga-icons";
import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useBots } from "@/lib/bots.ts";
import { ownerName, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { useWorkspace } from "@/lib/workspace.ts";
import { OwnerSidebar } from "@/shell/OwnerSidebar.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { SearchButton } from "@/shell/SearchDialog.tsx";
import { DirectoriesMenu, RecentChats, WorkspaceItems } from "@/shell/WorkspaceItems.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { Sidebar, SidebarContent } from "@/ui/primitives/sidebar.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Each column becomes its own page on a phone, with global search in both headers. */
function MobilePage({
	title,
	owner = false,
	children,
}: {
	title: string;
	owner?: boolean;
	children: ReactNode;
}) {
	const { workspace } = useWorkspace();
	const { bots } = useBots();
	return (
		<Sidebar
			role="region"
			aria-label={title}
			collapsible="none"
			className="@container/sidebar tab-bar-clearance min-h-0 w-full min-w-0 flex-1"
		>
			<PageHeader
				compact
				title={title}
				phoneSubtitle={owner ? undefined : workspace?.name}
				place={owner ? { kind: "homeChild" } : { kind: "tab" }}
				actions={
					<Row gap={2}>
						{!owner && bots?.some((bot) => bot.permissions.talk) && (
							<Link
								from="/$workspace"
								to="."
								className={buttonVariants({ size: "lg", className: "min-h-11" })}
							>
								<SquarePen className="hidden @sm/sidebar:block" />
								New chat
							</Link>
						)}
						<SearchButton>
							<Search20 className="size-5" />
						</SearchButton>
						{!owner && <DirectoriesMenu phone />}
					</Row>
				}
			/>
			{children}
		</Sidebar>
	);
}

/** The same pinned shortcuts, projects and bots as in the desktop sidebar. */
export function MobileHome() {
	return (
		<MobilePage title="Home">
			<SidebarContent>
				<div className="px-4 pt-4 empty:hidden">
					<RecentChats limit={2} />
				</div>
				<WorkspaceItems phone />
			</SidebarContent>
		</MobilePage>
	);
}

/** The selected project's or bot's pages and chat history, above the phone tabs. */
export function MobileOwner({ owner }: { owner: ResourceOwner }) {
	return (
		<MobilePage owner title={ownerName(owner)}>
			<div className="flex min-h-0 flex-1 flex-col">
				{"bot" in owner && !owner.bot.defaultProjectId ? (
					<Text role="status" size="sm" tone="muted" className="m-auto">
						Opening {owner.bot.name}…
					</Text>
				) : (
					<OwnerSidebar owner={owner} phone page={undefined} selectedChatId={undefined} />
				)}
			</div>
		</MobilePage>
	);
}
