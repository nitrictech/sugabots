import { ChevronLeft, CircleAlert, SquarePen } from "@nitric/suga-icons";
import { Link } from "@tanstack/react-router";
import { type ReactElement, type ReactNode, useState } from "react";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { type OwnerPageName, ownerPages, useOwnerProblems } from "@/lib/owner-pages.ts";
import { ownerLink, ownerName, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { OwnerWork, useOwnerWork } from "@/shell/OwnerWork.tsx";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarInput,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarSeparator,
	useSidebar,
} from "@/ui/primitives/sidebar.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Which of a bot's or project's own pages is open, if one is. */
export type OwnerSidebarPage = OwnerPageName | undefined;

/**
 * The sidebar on a bot's or a project's pages, beside the rail: the way back to
 * everything, its own pages, a search over its work, then
 * `OwnerWork`. The rail names which bot or project it is. A bot's chats are
 * those of its default project.
 */
export function OwnerSidebar({
	owner,
	selectedChatId,
	page,
	newChatOpen,
}: {
	owner: ResourceOwner;
	/** The chat open, marked in the list. */
	selectedChatId: string | undefined;
	/** The owner's own page open, if one is: its files, automations, computer, connectors or settings. */
	page: OwnerSidebarPage;
	/** Whether its new chat page is open. */
	newChatOpen: boolean;
}) {
	const work = useOwnerWork(owner);
	const problems = useOwnerProblems(owner, work.automationFailing);
	const computersOn = useComputerAccess().data?.enabled === true;
	const name = ownerName(owner);
	const [search, setSearch] = useState("");
	const { state } = useSidebar();
	return (
		// Put away, only the rail beside it shows, so its links leave the tab order too.
		// It takes the sidebar's width less the rail's; without min-w-0 a long chat title holds it at the
		// whole width, and the rail pushes its right edge out of sight.
		<Sidebar
			collapsible="none"
			className="hidden min-w-0 flex-1 md:flex"
			inert={state === "collapsed"}
		>
			<SidebarHeader className="m-2 gap-3.5">
				<Text size="base" weight="medium" tone="foreground" className="wrap-anywhere">
					{name}
				</Text>
				<SidebarInput
					type="search"
					aria-label={`Search ${name}'s chats`}
					placeholder="Search"
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					onKeyDown={(event) => {
						if (event.key === "Escape") setSearch("");
					}}
				/>
			</SidebarHeader>
			<SidebarSeparator />
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupContent>
						<nav aria-label={`${name}'s pages`}>
							<SidebarMenu className="gap-0.5">
								<PageItem
									// Exact, as every bot's and project's page is under the workspace's.
									link={
										<Link to="/$workspace" from="/$workspace" activeOptions={{ exact: true }} />
									}
									selected={false}
									icon={<ChevronLeft />}
									label="All projects and bots"
								/>
								{!("bot" in owner && owner.bot.deleted) && (
									<PageItem
										link={ownerLink(owner, { page: "newChat" })}
										selected={newChatOpen}
										icon={<SquarePen />}
										label="New chat"
									/>
								)}
								{ownerPages(owner, { computersOn }).map(({ to, label, icon: Icon }) => (
									<PageItem
										key={to.page}
										link={ownerLink(owner, to)}
										selected={to.page === page}
										problem={problems[to.page]}
										icon={<Icon />}
										label={label}
									/>
								))}
							</SidebarMenu>
						</nav>
					</SidebarGroupContent>
				</SidebarGroup>
				<SidebarSeparator />
				<OwnerWork owner={owner} work={work} selectedChatId={selectedChatId} search={search} />
			</SidebarContent>
		</Sidebar>
	);
}

/** One of the bot's or project's own pages: its icon and name, and a mark for something wrong that the page sets right. */
function PageItem({
	link,
	selected,
	icon,
	label,
	problem,
}: {
	link: ReactElement;
	selected: boolean;
	icon: ReactNode;
	label: string;
	problem?: string;
}) {
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				isActive={selected}
				aria-current={selected ? "page" : undefined}
				aria-description={problem}
				tooltip={problem ? { children: problem, hidden: false } : undefined}
				render={link}
			>
				{icon}
				<span>{label}</span>
				{problem && (
					<Text aria-hidden tone="destructive" className="ms-auto flex shrink-0">
						<CircleAlert />
					</Text>
				)}
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}
