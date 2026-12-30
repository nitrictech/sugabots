import { FolderOpen } from "@nitric/suga-icons";
import type { Project } from "@sugabots/contracts";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { PROJECTS_TO_JOIN, projectLink } from "@/lib/links.ts";
import { projectHeadcount } from "@/lib/project-headcount.ts";
import { useJoinProject, useProjects } from "@/lib/projects.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { useSidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";
import { useNewProject } from "@/shell/NewProject.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow } from "@/shell/Page.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { DirectoryPin } from "@/shell/WorkspaceShortcut.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { PrivateMark } from "@/ui/primitives/private-mark.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Find and pin joined projects or join a Public project in the workspace. */
export function ProjectsDirectory() {
	const { data: projects = [], isSuccess, isPending, error } = useProjects();
	const newProject = useNewProject();
	const join = useJoinProject();
	const shortcuts = useSidebarShortcuts();
	const navigate = useNavigate();
	const projectsByName = Map.groupBy(projects, (project) => project.name);
	const search = useSearchFilter(projects, (project) => [
		project.name,
		`/${project.slug}`,
		project.description,
	]);
	const joined = search.matches.filter((project) => project.isMember);
	const toJoin = search.matches.filter((project) => !project.isMember);
	const joinSection = useJoinSection(search.setQuery, isPending || search.searching);

	function projectAction(project: Project) {
		if (project.isMember) return <DirectoryPin owner={{ project }} shortcuts={shortcuts} />;
		if (!project.permissions.join) return null;
		return (
			<Button
				variant="outline"
				size="lg"
				aria-label={`Join ${project.name}`}
				disabled={join.isPending}
				onClick={() =>
					join.mutate(project.id, {
						onSuccess: () => void navigate(projectLink(project)),
					})
				}
			>
				{join.isPending && join.variables === project.id && <Spinner />}
				Join
			</Button>
		);
	}

	function row(project: Project) {
		const sharedName = (projectsByName.get(project.name)?.length ?? 0) > 1;
		const headcount = projectHeadcount({ members: project.memberCount, bots: project.botCount });
		return (
			<DirectoryRow
				key={project.id}
				icon={<ProjectInitial project={project} size="lg" />}
				name={
					<span className="flex items-center gap-1.5">
						{project.name}
						{project.visibility === "private" && <PrivateMark />}
					</span>
				}
				details={
					(project.description || sharedName || headcount) && (
						<>
							{project.description && <span className="block">{project.description}</span>}
							<SpacedText parts={[sharedName && `/${project.slug}`, headcount]} />
						</>
					)
				}
				render={project.isMember ? <Link {...projectLink(project)} /> : undefined}
				actions={projectAction(project)}
				error={join.error && join.variables === project.id ? failureMessage(join.error) : undefined}
			/>
		);
	}

	return (
		<DirectoryPage
			title="Projects"
			loading={isPending}
			empty={
				isSuccess &&
				projects.length === 0 && {
					title: "No projects yet",
					icon: <FolderOpen />,
					description: newProject.start
						? "Share chats and files with bots and other workspace members."
						: "Ask a project Manager to add you to a project.",
				}
			}
			place={{ kind: "homeChild" }}
			add={newProject.start && { label: "New project", onClick: newProject.start }}
			toolbar={
				projects.length > 0 && (
					<FilterField label="Filter projects" value={search.query} onChange={search.setQuery} />
				)
			}
		>
			{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			{shortcuts.error && <Alert variant="destructive">{shortcuts.error}</Alert>}
			{projects.length > 0 && search.matches.length === 0 && (
				<Text role="status" tone="muted" align="center" className="wrap-anywhere">
					{noMatchesLabel("projects", search.query)}
				</Text>
			)}
			{joined.length > 0 && (
				<DirectoryGroup heading={toJoin.length > 0 ? "Joined" : undefined}>
					{joined.map(row)}
				</DirectoryGroup>
			)}
			{toJoin.length > 0 && (
				<div id={PROJECTS_TO_JOIN} ref={joinSection} tabIndex={-1}>
					<DirectoryGroup heading="To join">{toJoin.map(row)}</DirectoryGroup>
				</div>
			)}
			{newProject.dialog}
		</DirectoryPage>
	);
}

/** The sidebar can target this section again while a filter has hidden it. */
function useJoinSection(setQuery: (value: string) => void, waitingForList: boolean) {
	const router = useRouter();
	const section = useRef<HTMLDivElement>(null);
	const [requested, setRequested] = useState(() => router.state.location.hash === PROJECTS_TO_JOIN);
	useEffect(
		() =>
			router.subscribe("onBeforeNavigate", ({ toLocation }) => {
				if (toLocation.hash !== PROJECTS_TO_JOIN) return;
				setQuery("");
				setRequested(true);
			}),
		[router, setQuery],
	);
	useLayoutEffect(() => {
		if (!requested || waitingForList) return;
		section.current?.focus({ preventScroll: true });
		section.current?.scrollIntoView({ block: "start" });
		setRequested(false);
	}, [requested, waitingForList]);
	return section;
}
