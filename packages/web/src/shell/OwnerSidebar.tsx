import { CircleAlert, SquarePen } from "@nitric/suga-icons";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { type OwnerPageName, ownerPages, useOwnerProblems } from "@/lib/owner-pages.ts";
import { OwnerLink, ownerLink, ownerName, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { OwnerWork, useOwnerWork } from "@/shell/OwnerWork.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarSeparator,
} from "@/ui/primitives/sidebar.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Which of a bot's or project's own pages is open, if one is. */
export type OwnerSidebarPage = OwnerPageName | undefined;

/**
 * A project's or bot's pages and chat history, beside the workspace navigation
 * or below the page header on a phone. The surrounding view names the owner.
 */
export function OwnerSidebar({
	owner,
	selectedChatId,
	page,
	newChatOpen,
	phone = false,
}: {
	owner: ResourceOwner;
	/** The chat open, marked in the list. */
	selectedChatId: string | undefined;
	/** The owner's own page open, if any. */
	page: OwnerSidebarPage;
	/** Whether its new chat page is open. */
	newChatOpen: boolean;
	/** Use larger targets when this is the whole page. */
	phone?: boolean;
}) {
	const work = useOwnerWork(owner);
	const problems = useOwnerProblems(owner, work.automationFailing);
	const computersOn = useComputerAccess().data?.enabled === true;
	const links = ownerPages(owner, { computersOn });
	const name = ownerName(owner);
	const direct = "bot" in owner;
	const size = phone ? "lg" : "default";

	return (
		<Sidebar collapsible="none" className="h-full min-h-0 w-full min-w-0">
			{!(direct && owner.bot.deleted) && (
				<Stack className="shrink-0 md:h-14">
					<SidebarHeader className="flex-1 justify-center">
						<OwnerLink
							owner={owner}
							to={{ page: "newChat" }}
							aria-current={newChatOpen ? "page" : undefined}
							aria-label={phone ? `New chat ${direct ? "with" : "in"} ${name}` : undefined}
							className={buttonVariants({ size: phone ? "lg" : "sm" })}
						>
							<SquarePen />
							New chat
						</OwnerLink>
					</SidebarHeader>
					<SidebarSeparator className="md:mx-0" />
				</Stack>
			)}
			<SidebarContent>
				<nav aria-label={`${name}'s pages`}>
					<SidebarGroup>
						<SidebarMenu className={phone ? "@lg/sidebar:grid @lg/sidebar:grid-cols-3" : "gap-1"}>
							{links.map(({ to, label, icon: Icon }) => {
								const problem = problems[to.page];
								return (
									<SidebarMenuItem key={to.page}>
										<SidebarMenuButton
											render={ownerLink(owner, to)}
											size={size}
											isActive={to.page === page}
											aria-current={to.page === page ? "page" : undefined}
											{...problemHint(problem)}
										>
											<Icon />
											{label}
											{problem && <ProblemMark />}
										</SidebarMenuButton>
									</SidebarMenuItem>
								);
							})}
						</SidebarMenu>
					</SidebarGroup>
				</nav>
				<SidebarSeparator />
				<OwnerWork owner={owner} work={work} selectedChatId={selectedChatId} phone={phone} />
			</SidebarContent>
		</Sidebar>
	);
}

function problemHint(problem: string | undefined) {
	if (!problem) return;
	return { "aria-description": problem, tooltip: { children: problem, hidden: false } };
}

function ProblemMark() {
	return (
		<Text aria-hidden tone="destructive" className="ms-auto flex shrink-0">
			<CircleAlert />
		</Text>
	);
}
