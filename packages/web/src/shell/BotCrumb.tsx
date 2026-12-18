import type { Bot, Project } from "@sugabots/contracts";
import { Link, type LinkComponentProps, type RegisteredRouter } from "@tanstack/react-router";
import { cn } from "cn";
import type { ReactNode } from "react";
import { botLink, projectLink } from "@/lib/links.ts";
import { ownerLinkOptions, type ResourceOwner } from "@/lib/resource-owner.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { breadcrumbText, Text } from "@/ui/primitives/typography.tsx";

/** Only an exact route match may mark a link as the current page. */
export function CrumbLink(props: LinkComponentProps<"a", RegisteredRouter, string, string>) {
	return (
		<Link
			{...props}
			activeOptions={{ exact: true }}
			className={cn(
				breadcrumbText,
				"focus-ring flex min-w-0 shrink items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground",
			)}
		/>
	);
}

/** A bot's face stays in place as the chat title loads beside it. */
export function BotCrumbFace({ bot }: { bot: Bot }) {
	return <BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={16} />;
}

/**
 * A bot at the head of a page's breadcrumb, as "Growth Desk / Files" has
 * it: its face and name, leading to its own page.
 */
export function BotCrumb({ bot }: { bot: Bot }) {
	return (
		<CrumbLink {...botLink(bot)} title={bot.name}>
			<BotCrumbFace bot={bot} />
			<span className="min-w-0 truncate">{bot.name}</span>
		</CrumbLink>
	);
}

/** A project at the head of a page's breadcrumb: its mark and name, leading to the project. */
export function ProjectCrumb({ project }: { project: Project }) {
	return (
		<CrumbLink {...projectLink(project)} title={project.name}>
			<ProjectInitial project={project} size="sm" />
			<span className="min-w-0 truncate">{project.name}</span>
		</CrumbLink>
	);
}

/** A bot or a project at the head of a page's breadcrumb. */
export function OwnerCrumb({ owner }: { owner: ResourceOwner }) {
	return "bot" in owner ? <BotCrumb bot={owner.bot} /> : <ProjectCrumb project={owner.project} />;
}

/** Between a breadcrumb's steps. */
function CrumbSeparator() {
	return (
		<Text aria-hidden size="sm" tone="muted" className="shrink-0">
			/
		</Text>
	);
}

/** Only ancestors are links. The heading follows this navigation in the same row. */
export function Breadcrumb({ children, section }: { children: ReactNode; section?: ReactNode }) {
	return (
		<nav aria-label="Breadcrumb" className="hidden min-w-0 shrink-2 md:block">
			<ol className="flex min-w-0 items-center gap-1.5">
				<li className="flex min-w-0 items-center gap-1.5">
					{children}
					<CrumbSeparator />
				</li>
				{section && (
					<li className="flex shrink-0 items-center gap-1.5">
						{section}
						<CrumbSeparator />
					</li>
				)}
			</ol>
		</nav>
	);
}

/** The label each owner page has in a breadcrumb. */
export const OWNER_PAGE_LABELS = {
	automations: "Automations",
	connectors: "Connectors",
	files: "Files",
	settings: "Settings",
} as const;

/**
 * Links to the owner and the page that lists the current item.
 */
export function OwnerPageCrumb({
	owner,
	page,
}: {
	owner: ResourceOwner;
	page: keyof typeof OWNER_PAGE_LABELS;
}) {
	return (
		<Breadcrumb
			section={
				<CrumbLink {...ownerLinkOptions(owner, { page })}>{OWNER_PAGE_LABELS[page]}</CrumbLink>
			}
		>
			<OwnerCrumb owner={owner} />
		</Breadcrumb>
	);
}
