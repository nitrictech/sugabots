import type { LivelyFace } from "@sugabots/avatars";
import { Link } from "@tanstack/react-router";
import { Bell, Hash, Search } from "lucide-react";
import { type ReactElement, type ReactNode, useRef } from "react";
import { approvalsLink, botLink, projectLink, projectsLink } from "@/lib/links.ts";
import { AttentionDot } from "@/shell/attention-dot.tsx";
import { TurnTakingAvatar } from "@/shell/Bot.tsx";
import { lockDescription, lockLabel, OwnerMark } from "@/shell/OwnerMark.tsx";
import { useSearchTrigger } from "@/shell/SearchDialog.tsx";
import { type BotStanding, describeAttention } from "@/shell/SidebarBot.tsx";
import { ProjectInitial, type ProjectWithAttention } from "@/shell/SidebarProject.tsx";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarSeparator,
} from "@/ui/primitives/sidebar.tsx";

/**
 * The workspace narrowed to icons, as the first of shadcn's nested sidebars
 * (its sidebar-09 block), while a bot or a project is open beside it: Search
 * and Approvals, then the member's Personal Assistants, their projects and their
 * bots, in the order the full sidebar lists them. Each names itself in a
 * tooltip and opens where it leads; the bot or project open is shaded. You sit
 * at its foot, as sidebar-09 puts its NavUser.
 */
export function IconRail({
	waitingApprovals,
	assistants,
	projects,
	bots,
	currentProjectSlug,
	currentBotHandle,
	footer,
}: {
	/** Approvals waiting on the member across the workspace. */
	waitingApprovals: number;
	/** The viewer's Personal Assistants, oldest first, with how each stands. */
	assistants: readonly BotStanding[];
	/** The projects the viewer is in, with how each stands. */
	projects: readonly ProjectWithAttention[];
	/** The bots the viewer pinned, with how each stands. */
	bots: readonly BotStanding[];
	currentProjectSlug: string | undefined;
	currentBotHandle: string | undefined;
	/** You, at its foot. */
	footer: ReactNode;
}) {
	const search = useSearchTrigger();
	return (
		<Sidebar collapsible="none" className="w-sidebar-icon-rail! border-r">
			<SidebarHeader>
				<SidebarMenu className="gap-0.5">
					{search && (
						<SidebarMenuItem>
							<SidebarMenuButton
								tooltip={{ children: "Search", hidden: false }}
								className="px-2.5 md:px-2"
								{...search}
							>
								<Search />
								<span className="sr-only">Search</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					)}
					<RailPlace
						label="Approvals"
						render={<Link {...approvalsLink()} />}
						attention={
							waitingApprovals > 0
								? { attention: "needsYou", label: `${waitingApprovals} waiting on you` }
								: undefined
						}
					>
						<Bell size={16} />
					</RailPlace>
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				<nav aria-label="Projects and bots">
					{assistants.length > 0 && (
						<RailGroup>
							{assistants.map((assistant) => (
								<BotPlace
									key={assistant.bot.id}
									standing={assistant}
									current={assistant.bot.handle === currentBotHandle}
								/>
							))}
						</RailGroup>
					)}
					<RailGroup ruled>
						{projects.map((projectWithAttention) => (
							<ProjectPlace
								key={projectWithAttention.project.id}
								projectWithAttention={projectWithAttention}
								current={projectWithAttention.project.slug === currentProjectSlug}
							/>
						))}
						{projects.length === 0 && (
							<RailPlace label="Join a project" render={<Link {...projectsLink()} />}>
								<Hash size={24} strokeWidth={1.75} />
							</RailPlace>
						)}
					</RailGroup>
					{bots.length > 0 && (
						<RailGroup ruled>
							{bots.map((standing) => (
								<BotPlace
									key={standing.bot.id}
									standing={standing}
									current={standing.bot.handle === currentBotHandle}
								/>
							))}
						</RailGroup>
					)}
				</nav>
			</SidebarContent>
			<SidebarFooter>{footer}</SidebarFooter>
		</Sidebar>
	);
}

/** One group of places, after a rule unless it's the first, as the full sidebar's groups follow one another. */
function RailGroup({ ruled = false, children }: { ruled?: boolean; children: ReactNode }) {
	return (
		<>
			{ruled && <SidebarSeparator />}
			<SidebarGroup>
				<SidebarGroupContent className="px-1.5 md:px-0">
					<SidebarMenu className="gap-0.5">{children}</SidebarMenu>
				</SidebarGroupContent>
			</SidebarGroup>
		</>
	);
}

/** A bot on the rail, as its face: the same lively face as its sidebar row. */
function BotPlace({ standing, current }: { standing: BotStanding; current: boolean }) {
	const face = useRef<LivelyFace>(null);
	const owner = { bot: standing.bot };
	return (
		<RailPlace
			label={standing.bot.name}
			lock={lockDescription(owner)}
			attention={describeAttention(standing)}
			render={<Link {...botLink(standing.bot)} onPointerEnter={() => face.current?.hop()} />}
			current={current}
		>
			<OwnerMark ownerId={standing.bot.id} lock={lockLabel(owner)}>
				<TurnTakingAvatar bot={standing.bot} size={24} faceRef={face} />
			</OwnerMark>
		</RailPlace>
	);
}

/** A project on the rail, as its tile: the same tile as its sidebar row. */
function ProjectPlace({
	projectWithAttention,
	current,
}: {
	projectWithAttention: ProjectWithAttention;
	current: boolean;
}) {
	const { project } = projectWithAttention;
	return (
		<RailPlace
			label={project.name}
			lock={lockDescription({ project })}
			attention={describeAttention(projectWithAttention)}
			render={<Link {...projectLink(project)} />}
			current={current}
		>
			<OwnerMark ownerId={project.id} lock={lockLabel({ project })}>
				<ProjectInitial project={project} size="nav" />
			</OwnerMark>
		</RailPlace>
	);
}

/**
 * One place on the rail, as sidebar-09's icon buttons are: `children` as its
 * mark, its name in a tooltip, shaded while it is open, with a dot at the
 * mark's corner while something in it is new or waits on the viewer. A screen
 * reader hears its lock and what waits in it after the name.
 */
function RailPlace({
	label,
	lock,
	attention,
	render,
	current = false,
	children,
}: {
	label: string;
	lock?: string;
	attention?: ReturnType<typeof describeAttention>;
	render: ReactElement;
	/** Whether it is the bot or project open. */
	current?: boolean;
	children: ReactNode;
}) {
	const said = [lock, attention?.label].filter(Boolean).join(", ");
	return (
		<SidebarMenuItem>
			<SidebarMenuButton
				tooltip={{ children: attention ? `${label}, ${attention.label}` : label, hidden: false }}
				isActive={current}
				// Faces and tiles at 24px, centred in the 32px button, folded or not; each icon keeps the
				// size it's drawn at, so a mark's lock stays small, rather than stock's 16px for every icon.
				className="justify-center p-1 [&_svg]:size-auto"
				render={render}
				aria-current={current ? "page" : undefined}
			>
				{children}
				{/* Its name, read rather than shown, as the tooltip shows it. */}
				<span className="sr-only">
					{label}
					{said && `, ${said}`}
				</span>
			</SidebarMenuButton>
			{attention && (
				// What's new or waits on the viewer, at the mark's corner, as stock icon sidebars have no badge.
				<AttentionDot
					attention={attention.attention}
					className="absolute top-0.5 right-0.5 size-2 ring-2 ring-sidebar"
				/>
			)}
		</SidebarMenuItem>
	);
}
