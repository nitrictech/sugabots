import { FolderOpen } from "@nitric/suga-icons";
import type { Project } from "@sugabots/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { failureMessage } from "@/lib/failure.ts";
import { PROJECTS_TO_JOIN, projectLink } from "@/lib/links.ts";
import { useJoinProject, useProjects } from "@/lib/projects.ts";
import { useNewProject } from "@/shell/NewProject.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow } from "@/shell/Page.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { PrivateMark } from "@/ui/primitives/private-mark.tsx";

export const JOIN_PROJECT_DESCRIPTION =
	"You'll join as a Contributor. You can read earlier chats, open files and post messages. Only new activity will count as unread.";

/**
 * Every project the member could be in: those they are in, then the public
 * ones they could join, each by name and what it's for, with Join or Open.
 * A + makes another.
 */
export function ProjectsDirectory() {
	const { data: projects, isSuccess, isPending, error } = useProjects();
	const newProject = useNewProject();
	const join = useJoinProject();
	const navigate = useNavigate();
	const empty = isSuccess && projects.length === 0;
	const yours = projects?.filter((project) => project.isMember) ?? [];
	const others = projects?.filter((project) => !project.isMember) ?? [];
	return (
		<DirectoryPage
			title="Projects"
			loading={isPending}
			empty={
				empty && {
					title: "No projects yet",
					icon: <FolderOpen />,
					description: newProject.start
						? "Share chats and files with bots and other workspace members."
						: "Ask someone in the workspace to make one.",
				}
			}
			place={{ kind: "homeChild" }}
			add={newProject.start && { label: "New project", onClick: newProject.start }}
		>
			{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			{yours.length > 0 && (
				<DirectoryGroup heading="Yours">
					{yours.map((project) => (
						<ProjectRow key={project.id} project={project} />
					))}
				</DirectoryGroup>
			)}
			{others.length > 0 && (
				<div id={PROJECTS_TO_JOIN}>
					<DirectoryGroup
						heading="To join"
						description={
							others.some((project) => project.permissions.join)
								? JOIN_PROJECT_DESCRIPTION
								: undefined
						}
					>
						{others.map((project) => (
							<ProjectRow
								key={project.id}
								project={project}
								onJoin={
									project.permissions.join
										? () =>
												join.mutate(project.id, {
													onSuccess: () => void navigate(projectLink(project)),
												})
										: undefined
								}
								joining={join.isPending && join.variables === project.id}
								joinError={
									join.error && join.variables === project.id
										? failureMessage(join.error)
										: undefined
								}
							/>
						))}
					</DirectoryGroup>
				</div>
			)}
			{newProject.dialog}
		</DirectoryPage>
	);
}

/** A project in the directory: its mark, name and what it's for, opening it once you're in. */
function ProjectRow({
	project,
	onJoin,
	joining = false,
	joinError,
}: {
	project: Project;
	/** Joins it, for a project the viewer is not in and may join. */
	onJoin?: () => void;
	joining?: boolean;
	joinError?: string;
}) {
	return (
		<DirectoryRow
			icon={<ProjectInitial project={project} />}
			name={
				<>
					{project.name} {project.visibility === "private" && <PrivateMark />}
				</>
			}
			details={project.description}
			error={joinError}
			render={project.isMember ? <Link {...projectLink(project)} /> : undefined}
			actions={
				!project.isMember &&
				onJoin && (
					<Button
						size="sm"
						variant="secondary"
						aria-label={`Join ${project.name}`}
						disabled={joining}
						onClick={onJoin}
					>
						Join
					</Button>
				)
			}
		/>
	);
}
