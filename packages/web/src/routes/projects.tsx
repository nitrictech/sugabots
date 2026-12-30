import type { Project } from "@sugabots/contracts";
import { createRoute, Link, Outlet } from "@tanstack/react-router";
import { prefetchChat, useProjectChatPlace } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { projectsLink } from "@/lib/links.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { findProject, useJoinProject, useProjects } from "@/lib/projects.ts";
import { FilesPage } from "@/screens/Files.tsx";
import { MobileOwner } from "@/shell/MobileHome.tsx";
import { OwnerNotFound } from "@/shell/OwnerNotFound.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { ProjectsDirectory } from "@/shell/ProjectsDirectory.tsx";
import { Panes } from "@/shell/Shell.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import {
	ChatPage,
	ChatScreen,
	chatLoaderDeps,
	NewChatPage,
	preloadChatScreensForWideLayout,
	RoutedChat,
	type SearchChange,
} from "./chat.tsx";
import { useProjectRouteOwner } from "./owner.ts";
import {
	type ChatSearch,
	decodeRouteId,
	redirectRunPageAddress,
	validateChatSearch,
	validateFileSearch,
} from "./search.ts";
import { shellRoute } from "./workspace.tsx";

/** Every project the member is in or could join, and making another. */
export const projectsRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/projects",
	component: () => (
		<Panes>
			<ProjectsDirectory />
		</Panes>
	),
});

export const projectRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/projects/$project",
	loader: preloadChatScreensForWideLayout,
	component: ProjectRoute,
});

/** A project's page beside the sidebar. */
function ProjectRoute() {
	const { project: slug } = projectRoute.useParams();
	const { data: projects, error } = useProjects();
	const project = findProject(projects, slug);
	if (!project) return <OwnerNotFound kind="project" error={error} />;
	// A public project the member isn't in, opened by its address: what it is, and Join.
	if (!project.isMember) {
		return (
			<Panes>
				<JoinProject project={project} />
			</Panes>
		);
	}
	return (
		<Panes>
			<Outlet />
		</Panes>
	);
}

/** A project the member can see before joining it. */
function JoinProject({ project }: { project: Project }) {
	const join = useJoinProject();
	return (
		<>
			<PageHeader title={project.name} place={{ kind: "homeChild" }} />
			<div className="max-md:mb-(--tab-bar-space) flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-3">
				<Stack gap={3} align="center" className="m-auto w-full max-w-xl">
					<ProjectInitial project={project} size="lg" />
					<Stack gap={2} align="center">
						<Heading level={1} variant="page" align="center" className="wrap-anywhere">
							{project.name}
						</Heading>
						<Text align="center" size="sm" tone="muted" className="wrap-anywhere">
							{project.description ?? "You're not in this project yet."}
						</Text>
					</Stack>
					{join.isError && <Alert variant="destructive">{failureMessage(join.error)}</Alert>}
					<Row gap={2} wrap justify="center">
						{project.permissions.join ? (
							<Button
								size="lg"
								className="min-w-24"
								aria-label={`Join ${project.name}`}
								disabled={join.isPending}
								onClick={() => join.mutate(project.id)}
							>
								{join.isPending ? "Joining…" : "Join"}
							</Button>
						) : (
							<Text size="sm">Ask a project member to add you.</Text>
						)}
						<Link
							{...projectsLink()}
							className={buttonVariants({
								variant: "secondary",
								size: "lg",
							})}
						>
							Browse projects
						</Link>
					</Row>
				</Stack>
			</div>
		</>
	);
}

/**
 * A project opened without a chat chosen: on a phone, its sidebar as a
 * page, to pick from, as a bot's is; on a wider screen, starting a chat with
 * its default bot from its first message, whether or not it has chats, which
 * are in its sidebar, as a bot's index does.
 */
export const projectIndexRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "/",
	loader: () => ChatPage.preload(),
	component: () => {
		const project = findProject(useProjects().data, projectIndexRoute.useParams().project);
		const wide = useMediaQuery(SIDE_BY_SIDE);
		if (!project) return null;
		return wide ? <ProjectNewChat project={project} /> : <MobileOwner owner={{ project }} />;
	},
});

/** Starting a chat in `project` from its first message. */
function ProjectNewChat({ project }: { project: Project }) {
	return <NewChatPage key={project.id} owner={{ project }} />;
}

/** Starting a chat in the project, from its first message. */
export const projectNewChatRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "/new",
	component: () => {
		const project = findProject(useProjects().data, projectNewChatRoute.useParams().project);
		return project ? <ProjectNewChat project={project} /> : null;
	},
});

export const projectFilesRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "/files",
	component: () => {
		const owner = useProjectRouteOwner();
		return owner ? <FilesPage key={owner.project.id} owner={owner} /> : null;
	},
});

export const projectFileRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "/files/$file",
	params: { parse: ({ file }) => ({ file: decodeRouteId(file) }) },
	validateSearch: (search: Record<string, unknown>) => validateFileSearch(search),
	component: () => {
		const owner = useProjectRouteOwner();
		const { file } = projectFileRoute.useParams();
		const { version } = projectFileRoute.useSearch();
		return owner ? <FilesPage owner={owner} selectedId={file} version={version} /> : null;
	},
});

/** One of a project's chats. */
export const projectChatRoute = createRoute({
	getParentRoute: () => projectRoute,
	path: "/$chat",
	params: { parse: ({ chat }) => ({ chat: decodeRouteId(chat) }) },
	validateSearch: (search: Record<string, unknown>) => validateChatSearch(search),
	beforeLoad: redirectRunPageAddress,
	// On every hover, not once per 30 s: the query cache, not the router,
	// decides what of the chat is still fresh.
	preloadStaleTime: 0,
	// Also run while the pointer is on a link here, so it is loading before the click.
	loaderDeps: chatLoaderDeps,
	loader: ({ context, params, deps }) => {
		prefetchChat(context.queries, params.chat, deps.target);
		return ChatPage.preload();
	},
	component: () => {
		const { project, chat } = projectChatRoute.useParams();
		const navigate = projectChatRoute.useNavigate();
		const search = projectChatRoute.useSearch();
		return (
			<ProjectChatScreen
				projectSlug={project}
				chatId={chat}
				search={search}
				navigate={(change) => void navigate(change)}
			/>
		);
	},
});

/**
 * One of the chats of the project at `projectSlug`, one of its
 * chats or automations' feeds, at its own address; see `RoutedChat`.
 */
function ProjectChatScreen({
	projectSlug,
	chatId,
	search,
	navigate,
}: {
	projectSlug: string;
	chatId: string;
	search: ChatSearch;
	navigate: (change: SearchChange) => void;
}) {
	return (
		<ChatScreen place={useProjectChatPlace(projectSlug, chatId)}>
			{(found, signedIn) => (
				<RoutedChat
					found={found}
					chatId={chatId}
					signedIn={signedIn}
					search={search}
					navigate={navigate}
				/>
			)}
		</ChatScreen>
	);
}
