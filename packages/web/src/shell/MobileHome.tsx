import { Search20 } from "@nitric/suga-icons";
import type { ReactNode } from "react";
import { ownerName, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { OwnerSidebar } from "@/shell/OwnerSidebar.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { SearchButton } from "@/shell/SearchDialog.tsx";
import { DirectoriesMenu, WorkspaceItems } from "@/shell/WorkspaceItems.tsx";
import { Sidebar, SidebarContent } from "@/ui/primitives/sidebar.tsx";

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
				place={owner ? { kind: "homeChild" } : { kind: "tab" }}
				actions={
					<>
						<SearchButton>
							<Search20 className="size-5" />
						</SearchButton>
						{!owner && <DirectoriesMenu phone />}
					</>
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
				<OwnerSidebar
					owner={owner}
					phone
					page={undefined}
					selectedChatId={undefined}
					newChatOpen={false}
				/>
			</div>
		</MobilePage>
	);
}
