import type { AttentionMark, NotificationSettings, Project } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { Lock } from "lucide-react";
import { projectLink } from "@/lib/links.ts";
import { ownerMarkTransition } from "@/lib/owner-mark.ts";
import { problemsLabel, useOwnerProblems } from "@/lib/owner-pages.ts";
import { projectPalettes } from "@/lib/project-looks.ts";
import { MutedMark, NotificationsContextMenu } from "@/screens/NotificationLevelMenu.tsx";
import { END_SLOT, hasNews, RowAttention } from "@/shell/SidebarBot.tsx";
import { ProblemMark } from "@/ui/attention-dot.tsx";
import { initialOf } from "@/ui/letter-tile.tsx";
import { sidebarRow } from "@/ui/sidebar-row.ts";

/** A project the viewer is in, with its unread messages, approvals and automation errors. */
export type ProjectWithAttention = AttentionMark & { project: Project };

/**
 * A project in the sidebar: one row, as a bot is, which opens the project,
 * where its chats are listed beside the rail. It says how much is new in it,
 * with an alert beside that while something is wrong that its settings or
 * automations set right, as a bot's row has, and is shaded while the page
 * open is in it. Right-clicked, it offers its notifications. A private
 * project's name carries a lock.
 */
export function SidebarProject({
	projectWithAttention,
	selected,
	notificationSettings,
}: {
	projectWithAttention: ProjectWithAttention;
	/** Whether the page open is in this project. */
	selected: boolean;
	/** What the viewer is notified about, once loaded. */
	notificationSettings?: NotificationSettings;
}) {
	const { project } = projectWithAttention;
	const problem = useProjectProblem(projectWithAttention);
	const attention = hasNews(projectWithAttention);
	const notificationPlace = { kind: "project", id: project.id } as const;
	const isPrivate = project.visibility === "private";
	return (
		<NotificationsContextMenu settings={notificationSettings} place={notificationPlace}>
			<Link
				{...projectLink(project)}
				aria-current={selected ? "page" : undefined}
				className={cn("group/project", sidebarRow({ selected }))}
			>
				<span style={ownerMarkTransition(project.id)} className="flex shrink-0">
					<ProjectInitial project={project} size="nav" />
				</span>
				<span
					className={cn(
						"min-w-0 truncate",
						attention
							? "font-semibold text-foreground"
							: "font-medium text-muted-foreground group-hover/project:text-foreground",
					)}
				>
					{project.name}
				</span>
				{isPrivate && <PrivateMark />}
				<MutedMark settings={notificationSettings} place={notificationPlace} />
				{(attention || problem) && (
					<span className={cn("ml-auto", END_SLOT, problem && attention && "w-auto gap-1.5")}>
						{/* Read after its name, as a row reads what waits in it. */}
						<span className="sr-only">, </span>
						<RowAttention
							unreadMessages={projectWithAttention.unreadMessages}
							needsApproval={projectWithAttention.needsApproval}
						/>
						{problem && <ProblemMark label={problem} />}
					</span>
				)}
			</Link>
		</NotificationsContextMenu>
	);
}

/** What is wrong with a project that its settings or automations set right, settings first. */
function useProjectProblem({
	project,
	failedAutomations,
}: ProjectWithAttention): string | undefined {
	return problemsLabel(useOwnerProblems({ project }, failedAutomations > 0));
}

/** The lock after a private project's name. */
export function PrivateMark() {
	return (
		<Lock
			role="img"
			aria-label="Private"
			size={11}
			strokeWidth={2.25}
			className="shrink-0 text-subtle-foreground"
		/>
	);
}

export function JoinProjectIcon({ size }: { size: number }) {
	return (
		<svg
			aria-hidden
			width={size}
			height={size}
			viewBox="0 0 28 28"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.5"
			strokeLinecap="round"
			className="shrink-0"
		>
			<path d="M8 12h12 M8 16h12 M12 7l-2 14 M18 7l-2 14" />
			<path d="M20 5h6 M23 2v6" />
		</svg>
	);
}

type ProjectMarkSource = Pick<Project, "name" | "color">;

/** How large a project's mark is drawn, from smallest to largest. */
const PROJECT_INITIAL_SIZES = {
	sm: "size-4 rounded text-3xs",
	md: "size-5 rounded-xs text-2xs",
	row: "size-7 rounded-sm text-xs",
	nav: "size-6 rounded-md text-2xs",
	lg: "size-11 rounded-xl text-sm",
	xl: "size-24 rounded-3xl text-3xl",
} as const;

/** A project as a small square holding its initial, in the project's colour. */
export function ProjectInitial({
	project,
	size = "md",
	className,
}: {
	/** Only what it is drawn from, so a project not made yet, such as New project's, can be drawn too. */
	project: ProjectMarkSource;
	/**
	 * `sm` is a quieter mark for a row that names its project: the letter in the
	 * project's colour on a tint of it. `row` heads a settings row, `nav` is
	 * the sidebar row's and the icon rail's alike, `lg` stands beside the title of the project's own
	 * settings, and `xl` heads a chat's details on a phone.
	 */
	size?: keyof typeof PROJECT_INITIAL_SIZES;
	className?: string;
}) {
	const palette = projectPalettes[project.color];
	const small = size === "sm";
	return (
		<span
			aria-hidden
			className={cn(
				"grid shrink-0 place-items-center font-semibold",
				PROJECT_INITIAL_SIZES[size],
				!small && "text-black/80",
				className,
			)}
			style={
				small ? { background: palette.tile, color: palette.swatch } : { background: palette.swatch }
			}
		>
			{initialOf(project.name)}
		</span>
	);
}
