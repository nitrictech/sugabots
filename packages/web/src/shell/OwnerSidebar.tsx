import { Link } from "@tanstack/react-router";
import { ChevronLeft, SquarePen } from "lucide-react";
import { type ReactElement, type ReactNode, useState } from "react";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { type OwnerPageName, ownerPages, useOwnerProblems } from "@/lib/owner-pages.ts";
import { ownerLink, ownerName, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { OwnerWork, useOwnerWork } from "@/shell/OwnerWork.tsx";
import { ProblemMark } from "@/ui/attention-dot.tsx";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarInput,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarSeparator,
	useSidebar,
} from "@/ui/sidebar.tsx";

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
	footer,
}: {
	owner: ResourceOwner;
	/** The chat open, marked in the list. */
	selectedChatId: string | undefined;
	/** The owner's own page open, if one is: its files, automations, computer, connectors or settings. */
	page: OwnerSidebarPage;
	/** Whether its new chat page is open. */
	newChatOpen: boolean;
	/** At its foot: you, Settings and Help, as the workspace's sidebar has. */
	footer: ReactNode;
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
			<SidebarHeader className="gap-3.5 border-b p-4">
				<div className="text-base font-medium text-foreground">{name}</div>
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
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupContent>
						<nav aria-label={`${name}'s pages`}>
							<SidebarMenu>
								<PageItem
									// Exact, as every bot's and project's page is under the workspace's.
									link={
										<Link to="/$workspace" from="/$workspace" activeOptions={{ exact: true }} />
									}
									selected={false}
									icon={<ChevronLeft />}
									label="All projects and bots"
								/>
								<PageItem
									link={ownerLink(owner, { page: "newChat" })}
									selected={newChatOpen}
									icon={<SquarePen />}
									label="New chat"
								/>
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
				<OwnerWork
					owner={owner}
					work={work}
					selectedChatId={selectedChatId}
					search={search}
					className="px-2 pt-2 pb-3"
				/>
			</SidebarContent>
			<SidebarFooter>{footer}</SidebarFooter>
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
				render={link}
			>
				{icon}
				<span>{label}</span>
				{problem && (
					<span aria-hidden className="ml-auto flex shrink-0">
						<ProblemMark label={problem} />
					</span>
				)}
			</SidebarMenuButton>
		</SidebarMenuItem>
	);
}
