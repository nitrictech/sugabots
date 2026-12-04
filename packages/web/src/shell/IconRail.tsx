import { useRender } from "@base-ui/react/use-render";
import type { LivelyFace } from "@sugabots/avatars";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { Search } from "lucide-react";
import { type ReactElement, type ReactNode, useRef } from "react";
import { botLink, projectLink, projectsLink } from "@/lib/links.ts";
import { OWNER_MARK_SIZE_PX, ownerMarkTransition } from "@/lib/owner-mark.ts";
import { TurnTakingAvatar } from "@/shell/Bot.tsx";
import { useSearchTrigger } from "@/shell/SearchDialog.tsx";
import { type BotStanding, describeAttention } from "@/shell/SidebarBot.tsx";
import {
	JoinProjectIcon,
	ProjectInitial,
	type ProjectWithAttention,
} from "@/shell/SidebarProject.tsx";
import { AttentionDot } from "@/ui/attention-dot.tsx";
import { Tooltip } from "@/ui/tooltip.tsx";

/**
 * The workspace's sidebar narrowed to icons, down the far left while a bot or
 * a project is open beside it: Search, then the member's Personal Assistants,
 * each project they are in as its tile, and their bots as faces. Each opens where it
 * leads; the bot or project open is shaded, and a dot marks what is new or
 * waits on the viewer. Their chats are in the sidebar beside it. A phone has
 * no rail. Its top is left clear for the button that puts the sidebar away,
 * as the sidebar's is.
 */
export function IconRail({
	assistants,
	projects,
	bots,
	currentProjectSlug,
	currentBotHandle,
}: {
	/** The viewer's Personal Assistants, oldest first, with how each stands. */
	assistants: readonly BotStanding[];
	/** The projects the viewer is in, with how each stands. */
	projects: readonly ProjectWithAttention[];
	/** The bots the viewer pinned, with how each stands. */
	bots: readonly BotStanding[];
	currentProjectSlug: string | undefined;
	currentBotHandle: string | undefined;
}) {
	const search = useSearchTrigger();
	return (
		<div className="scrollbar-none flex w-16 shrink-0 flex-col overflow-y-auto bg-rail pb-3 max-md:hidden">
			<div aria-hidden className="h-14 shrink-0" />
			{/* Search is of the whole workspace, so it comes before the places, not among them. */}
			{search && (
				<div className="flex flex-col items-center">
					<RailItem label="Search" render={<button type="button" {...search} />}>
						<Search aria-hidden size={18} strokeWidth={1.75} />
					</RailItem>
					<RailDivider />
				</div>
			)}
			<nav aria-label="Projects and bots" className="flex flex-col items-center">
				{assistants.length > 0 && (
					<ul className={RAIL_LIST}>
						{assistants.map((assistant) => (
							<li key={assistant.bot.id}>
								<BotPlace
									standing={assistant}
									current={assistant.bot.handle === currentBotHandle}
								/>
							</li>
						))}
					</ul>
				)}
				{/* With nothing above it, the sidebar's Projects heading starts its column. */}
				{assistants.length > 0 ? <RailDivider /> : <div aria-hidden className="h-8 shrink-0" />}
				<section aria-label="Projects">
					<ul className={RAIL_LIST}>
						{projects.map((projectWithAttention) => (
							<li key={projectWithAttention.project.id}>
								<RailItem
									label={projectWithAttention.project.name}
									render={<Link {...projectLink(projectWithAttention.project)} />}
									current={projectWithAttention.project.slug === currentProjectSlug}
									attentionMark={describeAttention(projectWithAttention)}
								>
									<span
										style={ownerMarkTransition(projectWithAttention.project.id)}
										className="flex"
									>
										<ProjectInitial project={projectWithAttention.project} size="nav" />
									</span>
								</RailItem>
							</li>
						))}
						{projects.length === 0 && (
							<li>
								<RailItem label="Browse projects" render={<Link {...projectsLink()} />}>
									<JoinProjectIcon size={28} />
								</RailItem>
							</li>
						)}
					</ul>
				</section>
				{bots.length > 0 && (
					<>
						<RailDivider />
						<section aria-label="Bots">
							<ul className={RAIL_LIST}>
								{bots.map((standing) => (
									<li key={standing.bot.id}>
										<BotPlace
											standing={standing}
											current={standing.bot.handle === currentBotHandle}
										/>
									</li>
								))}
							</ul>
						</section>
					</>
				)}
			</nav>
		</div>
	);
}

/**
 * A bot on the rail, as its face: the same lively face as its sidebar row, so
 * moving between the two draws one face, not two that differ.
 */
function BotPlace({ standing, current }: { standing: BotStanding; current: boolean }) {
	const face = useRef<LivelyFace>(null);
	return (
		<RailItem
			label={standing.bot.name}
			render={<Link {...botLink(standing.bot)} onPointerEnter={() => face.current?.hop()} />}
			current={current}
			attentionMark={describeAttention(standing)}
		>
			<span style={ownerMarkTransition(standing.bot.id)} className="flex">
				<TurnTakingAvatar bot={standing.bot} size={OWNER_MARK_SIZE_PX} faceRef={face} />
			</span>
		</RailItem>
	);
}

function RailDivider() {
	return (
		<div aria-hidden className="flex h-6 shrink-0 items-center">
			<span className="h-px w-6 bg-border" />
		</div>
	);
}

/** A section's places, spaced as the sidebar's rows are. */
const RAIL_LIST = "m-0 flex list-none flex-col items-center gap-px p-0";

/**
 * One place on the rail: `children` as its mark, named by a tooltip, shaded
 * while it is open, with a dot at its corner for `attentionMark`.
 */
function RailItem({
	label,
	render,
	current,
	attentionMark,
	children,
}: {
	label: string;
	render: ReactElement;
	/** Whether it is the bot or project open. */
	current?: boolean;
	attentionMark?: ReturnType<typeof describeAttention>;
	children: ReactNode;
}) {
	const link = useRender({
		render,
		props: {
			"aria-current": current ? "page" : undefined,
			className: cn(
				"focus-ring relative grid h-8 w-10 place-items-center rounded-md transition-colors",
				current
					? "bg-row-selected text-foreground"
					: "text-subtle-foreground hover:bg-row-hover hover:text-foreground",
			),
			children: (
				<>
					{children}
					<span className="sr-only">
						{label}
						{attentionMark && `, ${attentionMark.label}`}
					</span>
					{attentionMark && (
						<AttentionDot
							attention={attentionMark.attention}
							className="absolute top-0.5 right-0.5 size-2 ring-2 ring-rail"
						/>
					)}
				</>
			),
		},
	});
	return (
		<Tooltip label={label} side="right">
			{link}
		</Tooltip>
	);
}
