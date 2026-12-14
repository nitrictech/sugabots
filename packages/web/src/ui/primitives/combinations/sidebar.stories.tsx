import { ChevronDown, MoreHorizontal, Plus } from "lucide-react";
import preview from "#storybook/preview";
import { Avatar, AvatarFallback } from "@/ui/primitives/avatar.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupAction,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuBadge,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
} from "@/ui/primitives/sidebar.tsx";

/**
 * Sidebar options used together in our pages, built from shadcn's Sidebar docs: a collapsible group
 * (its "SidebarGroup" section) with one group action, and menu buttons with a 24px Avatar, a badge
 * and a menu action. One group action per group, and Avatar's stock small size, are approved choices.
 */
const meta = preview.meta({
	title: "Primitives/Sidebar/Combinations",
	parameters: { layout: "fullscreen" },
});

const bots = [
	{ name: "Ledger", initial: "L", unread: 3, active: true },
	{ name: "Briefing", initial: "B", unread: 0, active: false },
	{ name: "Scout", initial: "S", unread: 12, active: false },
];

export const CollapsibleGroupWithAvatars = meta.story({
	name: "Collapsible group with one action, avatars, badges and menu actions on hover",
	render: () => (
		<SidebarProvider>
			<Sidebar collapsible="none">
				<SidebarContent>
					<Collapsible defaultOpen className="group/collapsible">
						<SidebarGroup>
							<SidebarGroupLabel render={<CollapsibleTrigger />}>
								Bots
								{/* Approved: beside the name, not at the far right, so the group action keeps the right edge. */}
								<ChevronDown className="transition-transform group-data-open/collapsible:rotate-180" />
							</SidebarGroupLabel>
							<SidebarGroupAction>
								<Plus /> <span className="sr-only">New bot</span>
							</SidebarGroupAction>
							<CollapsibleContent>
								<SidebarGroupContent>
									<SidebarMenu>
										{bots.map((bot) => (
											<SidebarMenuItem key={bot.name}>
												<SidebarMenuButton
													render={<a href={`#${bot.name}`} />}
													isActive={bot.active}
												>
													<Avatar size="sm">
														<AvatarFallback>{bot.initial}</AvatarFallback>
													</Avatar>
													<span>{bot.name}</span>
												</SidebarMenuButton>
												{/* Approved: the count steps aside while the row's ⋯ shows, so the two never overlap. */}
												{bot.unread > 0 && (
													<SidebarMenuBadge className="group-focus-within/menu-item:hidden group-hover/menu-item:hidden">
														{bot.unread}
													</SidebarMenuBadge>
												)}
												<SidebarMenuAction showOnHover>
													<MoreHorizontal /> <span className="sr-only">More for {bot.name}</span>
												</SidebarMenuAction>
											</SidebarMenuItem>
										))}
									</SidebarMenu>
								</SidebarGroupContent>
							</CollapsibleContent>
						</SidebarGroup>
					</Collapsible>
				</SidebarContent>
			</Sidebar>
		</SidebarProvider>
	),
});
