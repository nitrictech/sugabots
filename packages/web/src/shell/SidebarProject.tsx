import type { AttentionMark, NotificationSettings, Project } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { projectLink } from "@/lib/links.ts";
import { problemsLabel, useOwnerProblems } from "@/lib/owner-pages.ts";
import { projectPalettes } from "@/lib/project-looks.ts";
import { MutedMark, NotificationsContextMenu } from "@/screens/NotificationLevelMenu.tsx";
import { OwnerMark, visibilityLabel } from "@/shell/OwnerMark.tsx";
import { hasNews, RowEnd, RowName } from "@/shell/SidebarBot.tsx";
import { initialOf } from "@/ui/primitives/initial.ts";
import { SidebarMenuSubButton, SidebarMenuSubItem } from "@/ui/primitives/sidebar.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** A project the viewer is in, with its unread messages, approvals and automation errors. */
export type ProjectWithAttention = AttentionMark & { project: Project };

/**
 * A project in the sidebar, listed under one of the Projects group's
 * visibilities: one row, as a bot is, which opens the project, where its chats
 * are listed beside the rail. It says how much is new in it, with an alert
 * beside that while something is wrong that its settings or automations set
 * right, as a bot's row has, and is shaded while the page open is in it.
 * Right-clicked, it offers its notifications.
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
	const notificationPlace = { kind: "project", id: project.id } as const;
	const visibility = visibilityLabel({ project });
	return (
		<SidebarMenuSubItem>
			<NotificationsContextMenu settings={notificationSettings} place={notificationPlace}>
				<SidebarMenuSubButton
					isActive={selected}
					render={<Link {...projectLink(project)} aria-current={selected ? "page" : undefined} />}
				>
					<OwnerMark ownerId={project.id}>
						<ProjectInitial project={project} size="nav" />
					</OwnerMark>
					<RowName bold={hasNews(projectWithAttention)}>{project.name}</RowName>
					{visibility && <span className="sr-only">{visibility}</span>}
					<MutedMark settings={notificationSettings} place={notificationPlace} />
					<RowEnd
						unreadMessages={projectWithAttention.unreadMessages}
						needsApproval={projectWithAttention.needsApproval}
						problem={problem}
					/>
				</SidebarMenuSubButton>
			</NotificationsContextMenu>
		</SidebarMenuSubItem>
	);
}

/** What is wrong with a project that its settings or automations set right, settings first. */
function useProjectProblem({
	project,
	failedAutomations,
}: ProjectWithAttention): string | undefined {
	return problemsLabel(useOwnerProblems({ project }, failedAutomations > 0));
}

export type ProjectMarkSource = Pick<Project, "name" | "color">;

/** How large a project's mark is drawn, from smallest to largest. */
const PROJECT_INITIAL_SIZES = {
	sm: "size-4",
	md: "size-5",
	row: "size-7",
	nav: "size-6",
	lg: "size-11",
	xl: "size-24",
} as const;

const radius = { sm: "sm", md: "sm", row: "sm", nav: "md", lg: "xl", xl: "3xl" } as const;

/** A project as a small square holding its initial, in the project's color. */
export function ProjectInitial({
	project,
	size = "md",
}: {
	/** Only what it is drawn from, so a project not made yet, such as New project's, can be drawn too. */
	project: ProjectMarkSource;
	/**
	 * `sm` is a quieter mark for a row that names its project: the letter in the
	 * project's color on a tint of it. `row` heads a settings row, `nav` is
	 * the sidebar row's, `lg` stands beside the title of the project's own
	 * settings, and `xl` heads a chat's details on a phone.
	 */
	size?: keyof typeof PROJECT_INITIAL_SIZES;
}) {
	const palette = projectPalettes[project.color];
	const text = size === "xl" ? "3xl" : size === "lg" ? "sm" : "xs";
	// The swatch stays bright in both modes, so the letter on it needs the darker color.
	const colors =
		size === "sm"
			? { backgroundColor: palette.tile, color: palette.swatch }
			: {
					backgroundColor: palette.swatch,
					color: "light-dark(var(--foreground), var(--background))",
				};
	return (
		<Surface
			aria-hidden
			radius={radius[size]}
			className={cn("grid shrink-0 overflow-hidden", PROJECT_INITIAL_SIZES[size])}
		>
			<span className="grid place-items-center" style={colors}>
				<Text size={text} weight="semibold">
					{initialOf(project.name)}
				</Text>
			</span>
		</Surface>
	);
}
