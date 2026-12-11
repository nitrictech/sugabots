import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { BookOpen, Bot, Hash, Plus, Search } from "lucide-react";
import type { ReactNode } from "react";
import { ownAssistants, useBots } from "@/lib/bots.ts";
import { useAttentionMarks } from "@/lib/chats.ts";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { botSkillsLink, botsLink, projectLink, projectsLink, skillsLink } from "@/lib/links.ts";
import { ownerPages } from "@/lib/owner-pages.ts";
import { useProjects } from "@/lib/projects.ts";
import { OwnerLink, ownerLink, ownerName, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { botSkillsQuery } from "@/lib/skills.ts";
import { OwnerWork, useOwnerWork } from "@/shell/OwnerWork.tsx";
import { SearchButton } from "@/shell/SearchDialog.tsx";
import { sidebarBots } from "@/shell/Sidebar.tsx";
import { SidebarBot } from "@/shell/SidebarBot.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { Badge } from "@/ui/badge.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { Item, ItemContent, ItemMedia, ItemTitle } from "@/ui/item.tsx";
import { SectionLabel } from "@/ui/section-label.tsx";
import { sidebarRow } from "@/ui/sidebar-row.ts";

/** A row of Home on a phone, sized for a thumb. */
const HOME_ROW = sidebarRow({ phone: true });

/** A page of Home on a phone, under its title, with `action` beside it. */
function MobilePage({
	title,
	action,
	children,
}: {
	title: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section
			aria-label={title}
			className="@container/sidebar flex min-h-0 min-w-0 flex-1 flex-col bg-list pt-safe-or-3"
		>
			<header className="flex items-center gap-2 pt-4 pr-3 pb-3 pl-4">
				<h1 className="m-0 min-w-0 flex-1 truncate font-semibold text-xl text-foreground tracking-tight">
					{title}
				</h1>
				{action}
			</header>
			<div className="tab-bar-clearance flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-2 pb-4 pl-1.5">
				{children}
			</div>
		</section>
	);
}

/**
 * Home on a phone: the Personal Assistants, the projects the member is in and
 * the bots they pinned, each opening its chats.
 */
export function MobileHome() {
	const { data: projects } = useProjects();
	const { bots } = useBots();
	const assistants = ownAssistants(bots);
	const { attentionMarkOf } = useAttentionMarks();
	const pinned = sidebarBots(bots ?? []);
	return (
		<MobilePage
			title="Home"
			action={
				<SearchButton>
					<Search strokeWidth={2.2} />
				</SearchButton>
			}
		>
			{assistants.length > 0 && (
				<ul className="m-0 flex list-none flex-col gap-px p-0">
					{assistants.map((assistant) => (
						<SidebarBot
							key={assistant.id}
							standing={{ bot: assistant, ...attentionMarkOf(assistant.defaultProjectId) }}
							selected={false}
						/>
					))}
				</ul>
			)}
			<Item size="sm" render={<Link {...skillsLink()} />}>
				<ItemMedia variant="icon">
					<BookOpen />
				</ItemMedia>
				<ItemContent>
					<ItemTitle>Skills</ItemTitle>
				</ItemContent>
			</Item>
			<HomeSection label="Projects">
				{projects
					?.filter((project) => project.isMember)
					.map((project) => (
						<Link key={project.id} {...projectLink(project)} className={HOME_ROW}>
							<ProjectInitial project={project} />
							<span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
						</Link>
					))}
				<Link {...projectsLink()} className={HOME_ROW}>
					<Hash aria-hidden size={18} strokeWidth={1.75} className="shrink-0" />
					Browse projects
				</Link>
			</HomeSection>
			<HomeSection label="Bots">
				<ul className="m-0 flex list-none flex-col gap-px p-0">
					{pinned.map((bot) => (
						<SidebarBot
							key={bot.id}
							standing={{ bot, ...attentionMarkOf(bot.defaultProjectId) }}
							selected={false}
						/>
					))}
				</ul>
				<Link {...botsLink()} className={HOME_ROW}>
					<Bot aria-hidden size={18} strokeWidth={1.75} className="shrink-0" />
					Browse bots
				</Link>
			</HomeSection>
		</MobilePage>
	);
}

/**
 * A bot or a project on a phone, its sidebar as a page: its work, as the
 * sidebar beside it lists it on a wider screen, then its own pages, and + to
 * start a chat.
 */
export function MobileOwner({ owner }: { owner: ResourceOwner }) {
	const work = useOwnerWork(owner);
	const computersOn = useComputerAccess().data?.enabled === true;
	const name = ownerName(owner);
	const { data: skills } = useQuery(
		botSkillsQuery("bot" in owner && owner.bot.permissions.talk ? owner.bot.id : undefined),
	);
	return (
		<MobilePage
			title={name}
			action={
				<IconButton
					label={"bot" in owner ? `New chat with ${name}` : `New chat in ${name}`}
					render={ownerLink(owner, { page: "newChat" })}
				>
					<Plus strokeWidth={2.2} />
				</IconButton>
			}
		>
			<OwnerWork owner={owner} work={work} selectedChatId={undefined} />
			<HomeSection label="Pages">
				{ownerPages(owner, { computersOn }).map(({ to, label, icon: Icon }) =>
					to.page === "skills" ? (
						<Item key={to.page} size="sm" render={<Link {...botSkillsLink(to.bot)} />}>
							<ItemMedia variant="icon">
								<Icon />
							</ItemMedia>
							<ItemContent>
								<ItemTitle>{label}</ItemTitle>
							</ItemContent>
							{skills && <Badge variant="secondary">{skills.length}</Badge>}
						</Item>
					) : (
						<OwnerLink
							key={to.page}
							owner={owner}
							to={to}
							className={cn(HOME_ROW, "[&>svg]:size-5 [&>svg]:shrink-0")}
						>
							<Icon />
							{label}
						</OwnerLink>
					),
				)}
			</HomeSection>
		</MobilePage>
	);
}

function HomeSection({ label, children }: { label: string; children: ReactNode }) {
	return (
		<section aria-label={label} className="flex flex-col gap-px">
			<SectionLabel headingLevel={2} className="px-3 pb-1">
				{label}
			</SectionLabel>
			{children}
		</section>
	);
}
