import { FolderOpen } from "@nitric/suga-icons";
import type { Project } from "@sugabots/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { PROJECTS_TO_JOIN, projectLink } from "@/lib/links.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useJoinProject, useProjects } from "@/lib/projects.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { useSidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";
import { useNewProject } from "@/shell/NewProject.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryPin, DirectoryRow } from "@/shell/Page.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { PrivateMark } from "@/ui/primitives/private-mark.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * Every project the member could be in: those they are in, then the public
 * ones they could join, each with its membership and the option to pin or join it.
 * A + makes another.
 */
export function ProjectsDirectory() {
	const { data: projects, isSuccess, isPending, error } = useProjects();
	const newProject = useNewProject();
	const join = useJoinProject();
	const shortcuts = useSidebarShortcuts();
	const navigate = useNavigate();
	const empty = isSuccess && projects.length === 0;
	const search = useSearchFilter(projects ?? [], (project) => [
		project.name,
		project.slug,
		project.description,
	]);
	const yours = search.matches.filter((project) => project.isMember);
	const others = search.matches.filter((project) => !project.isMember);

	function row(project: Project) {
		const joining = join.isPending && join.variables === project.id;
		const joinError =
			join.error && join.variables === project.id ? failureMessage(join.error) : undefined;
		const action = project.isMember ? (
			<DirectoryPin owner={{ project }} shortcuts={shortcuts} />
		) : (
			project.permissions.join && (
				<Button
					size="lg"
					variant="secondary"
					aria-label={`Join ${project.name}`}
					disabled={joining}
					onClick={() =>
						join.mutate(project.id, { onSuccess: () => void navigate(projectLink(project)) })
					}
				>
					{joining ? "Joining…" : "Join"}
				</Button>
			)
		);
		return <ProjectRow key={project.id} project={project} actions={action} joinError={joinError} />;
	}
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
			toolbar={
				isSuccess &&
				!empty && (
					<FilterField label="Filter projects" value={search.query} onChange={search.setQuery} />
				)
			}
			add={newProject.start && { label: "New project", onClick: newProject.start }}
		>
			{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			{shortcuts.error && <Alert variant="destructive">{shortcuts.error}</Alert>}
			{search.searching && search.matches.length === 0 && !error && (
				<Text as="p" role="status" size="sm" tone="muted" className="wrap-anywhere">
					{noMatchesLabel("projects", search.query)}
				</Text>
			)}
			{yours.length > 0 && <DirectoryGroup heading="Yours">{yours.map(row)}</DirectoryGroup>}
			{others.length > 0 && (
				<div id={PROJECTS_TO_JOIN}>
					<DirectoryGroup heading="To join">{others.map(row)}</DirectoryGroup>
				</div>
			)}
			{newProject.dialog}
		</DirectoryPage>
	);
}

/** A project in the directory: its mark, name and what it's for, opening it once you're in. */
function ProjectRow({
	project,
	actions,
	joinError,
}: {
	project: Project;
	actions: ReactNode;
	joinError?: string;
}) {
	const { memberCount, botCount } = project;
	return (
		<DirectoryRow
			icon={<ProjectInitial project={project} size="row" />}
			name={
				<>
					{project.name} {project.visibility === "private" && <PrivateMark />}
				</>
			}
			details={
				(project.description || memberCount !== undefined || botCount !== undefined) && (
					<SpacedText
						parts={[
							memberCount !== undefined && formatCount(memberCount, "member", "members"),
							botCount !== undefined && formatCount(botCount, "bot", "bots"),
							project.description,
						]}
					/>
				)
			}
			error={joinError}
			render={project.isMember ? <Link {...projectLink(project)} /> : undefined}
			actions={actions}
		/>
	);
}
