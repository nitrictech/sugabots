import { Bot as BotIcon } from "@nitric/suga-icons";
import type { Workspace, WorkspacePermissions } from "@sugabots/contracts";
import { useQuery } from "@tanstack/react-query";
import { createRoute, Link, Navigate, Outlet, useMatch, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { botsQuery, useBots, useOpenBot } from "@/lib/bots.ts";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { botsLink, projectsLink } from "@/lib/links.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { settingsSearchValue, validateSettingsSearch } from "@/lib/open-settings.ts";
import { useProjects } from "@/lib/projects.ts";
import { loadFailure } from "@/lib/query.ts";
import { comparePinPositions } from "@/lib/sidebar-shortcuts.ts";
import { useWorkspace, useWorkspaceStanding, useWorkspaces } from "@/lib/workspace.ts";
import { BotPicker } from "@/shell/BotPicker.tsx";
import { LoadFailure } from "@/shell/LoadFailure.tsx";
import { MobileHome } from "@/shell/MobileHome.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { Page } from "@/shell/Page.tsx";
import { Panes, Shell } from "@/shell/Shell.tsx";
import { Splash } from "@/shell/Splash.tsx";
import { You } from "@/shell/You.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { NewChatPage, preloadChatScreensForWideLayout } from "./chat.tsx";
import { MissingPage, requireSignedIn, rootRoute } from "./root.tsx";

export const indexRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/",
	beforeLoad: requireSignedIn,
	loader: preloadChatScreensForWideLayout,
	component: LandingRoute,
});

/**
 * Opens the chosen workspace, unless that would take the caller into its setup
 * and another is set up. One left part way then opens when asked for by its
 * address or the switcher, or here when there is no other.
 */
function LandingRoute() {
	const { workspace: chosen, isPending, failure, refetch } = useWorkspace();
	const workspaces = useWorkspaces();
	const standing = useWorkspaceStanding();
	if (failure) {
		return (
			<LoadFailure title="Couldn't load your workspace" error={failure.error} retry={refetch} />
		);
	}
	if (isPending) return <Splash />;
	if (!chosen) return <Navigate to="/workspace-setup" replace />;
	if (chosen.setUpAt === null && standing.isPending) {
		return <Splash />;
	}
	const setUp = workspaces.data?.find((one) => one.setUpAt !== null);
	const landing =
		setUp && opensIntoWorkspaceSetup(chosen, standing.data?.permissions) ? setUp : chosen;
	return <Navigate to="/$workspace" params={{ workspace: landing.slug }} replace />;
}

/** The frame, for the workspace the address names. */
export const shellRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/$workspace",
	beforeLoad: requireSignedIn,
	// Settings open over any page in the workspace, so every one of them can name them.
	validateSearch: validateSettingsSearch,
	component: function WorkspaceRoute() {
		const lookup = useMatch({
			from: "/$workspace/chats/$chat",
			shouldThrow: false,
			select: (match) => match.status,
		});
		// The chat lookup has its own retry if it could not read the workspace.
		if (lookup === "error" || lookup === "pending") return <Outlet />;
		return <ShellRoute />;
	},
});

/**
 * Where the workspace opens: a new chat with a bot the member picks, starting
 * with their first pinned bot. Nothing is made for them unasked.
 */
export const workspaceIndexRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/",
	// The bot chosen in one workspace isn't in the next.
	remountDeps: ({ params }) => params.workspace,
	loader: preloadChatScreensForWideLayout,
	component: HomeRoute,
});

function HomeRoute() {
	const { bots } = useBots();
	const newBot = useNewBot();
	const [chosenId, setChosenId] = useState<string>();
	// Pinned first, as the sidebar lists them.
	const talkable = (bots ?? [])
		.filter((bot) => bot.permissions.talk)
		.sort(
			(one, other) => Number(other.pinned) - Number(one.pinned) || comparePinPositions(one, other),
		);
	// Keep the bot first shown, so unpinning it doesn't move a draft to another bot.
	if (chosenId === undefined && talkable[0]) setChosenId(talkable[0].id);
	// None once the chosen bot is deleted: the member picks the next, which may share its name.
	const picked = chosenId === undefined ? talkable[0] : talkable.find((one) => one.id === chosenId);
	// The page shows a bot either way; it holds the draft while none is picked.
	const bot = picked ?? talkable[0];
	const opening = useOpenBot(bot);
	if (!bot || opening.error) {
		const title = bot ? "Couldn’t open this bot" : "No bots yet";
		return (
			<Panes>
				<Page
					title={title}
					place={{ kind: "homeChild" }}
					empty={{
						title,
						icon: <BotIcon />,
						description: bot
							? "Try again or choose a different bot."
							: newBot.start
								? "Create a bot to start a direct chat, or open a project."
								: "Open a project or ask a workspace member to share a bot with you.",
						actions: (
							<>
								{bot ? (
									<Button disabled={opening.retrying} onClick={opening.retry}>
										{opening.retrying ? "Trying again…" : "Try again"}
									</Button>
								) : (
									newBot.start && <Button onClick={newBot.start}>New bot</Button>
								)}
								<Link
									{...(bot ? botsLink() : projectsLink())}
									className={buttonVariants({ variant: "secondary" })}
								>
									{bot ? "Browse bots" : "Browse projects"}
								</Link>
							</>
						),
					}}
				>
					{newBot.dialog}
				</Page>
			</Panes>
		);
	}
	if (opening.pending) return <Splash />;
	return (
		<Panes>
			<NewChatPage
				owner={{ bot }}
				held={!picked && "The bot you chose is gone. Choose another to start this chat."}
				heading={
					<>
						What can{" "}
						<BotPicker
							bots={talkable}
							chosen={picked}
							onChoose={(chosen) => setChosenId(chosen.id)}
							trigger={
								// A list opener is named, not read out, so its name carries the bot it shows.
								<Button
									variant="outline"
									aria-label={picked ? `Bot: ${picked.name}` : "Choose a bot"}
								>
									{picked?.name ?? "Choose a bot"}
								</Button>
							}
						/>{" "}
						help you with?
					</>
				}
			/>
		</Panes>
	);
}

function ShellRoute() {
	const workspace = useWorkspace();
	const workspaces = useWorkspaces();
	const standing = useWorkspaceStanding();
	const bots = useQuery(botsQuery(workspace.workspace?.id));
	const projects = useProjects();
	const computers = useComputerAccess();

	if (workspace.failure) {
		return (
			<LoadFailure
				title="Couldn't load your workspace"
				error={workspace.failure.error}
				retry={workspace.refetch}
			/>
		);
	}
	if (workspace.isPending) return <Splash />;
	if (!workspace.workspace) {
		// Somebody in no workspace at all has one to make, not a wrong address.
		return workspaces.data?.length === 0 ? (
			<Navigate to="/workspace-setup" replace />
		) : (
			<MissingPage title="Workspace not found">
				It may have been deleted, or you're not a member of it.
			</MissingPage>
		);
	}
	if (workspace.workspace.setUpAt === null) {
		// Setup left part way is finished before the workspace is used, by whoever may finish it.
		// Anybody invited part way through uses it as it is.
		const standingFailure = loadFailure(standing);
		if (standingFailure) {
			return (
				<LoadFailure
					title="Couldn't load your workspace"
					error={standingFailure.error}
					retry={standing.refetch}
				/>
			);
		}
		if (standing.isPending) return <Splash />;
		if (opensIntoWorkspaceSetup(workspace.workspace, standing.data?.permissions)) {
			return (
				<Navigate to="/workspace-setup" search={{ workspace: workspace.workspace.slug }} replace />
			);
		}
	}
	const sidebarQueries = [bots, projects, computers];
	const failed = sidebarQueries.filter((query) => loadFailure(query));
	if (failed[0]) {
		return (
			<LoadFailure
				title="Couldn't load your workspace"
				error={failed[0].error}
				retry={() => Promise.all(failed.map((query) => query.refetch()))}
			/>
		);
	}
	if (sidebarQueries.some((query) => query.isPending)) return <Splash />;
	return <Shell />;
}

/**
 * Whether opening `workspace` takes the caller into its setup instead: it is
 * still being set up, and they may finish it, which takes
 * `workspace.providers.manage`.
 */
function opensIntoWorkspaceSetup(
	workspace: Workspace,
	permissions: WorkspacePermissions | undefined,
): boolean {
	return workspace.setUpAt === null && permissions?.manageProviders === true;
}

/**
 * You on a phone, where the sidebar's foot has no room: your workspace, its
 * settings, and signing out. A wider screen, as a window widened from a phone's
 * size, has a settings dialog instead, which it opens over the workspace's
 * home in this page's place, at whichever page of them was open.
 */
export const youRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/you",
	component: function YouRoute() {
		const wide = useMediaQuery(SIDE_BY_SIDE);
		const settings = useSearch({ from: "/$workspace", select: (search) => search.settings });
		if (wide) {
			return (
				<Navigate
					from="/$workspace"
					to="."
					search={{ settings: settings ?? settingsSearchValue({ kind: "sections" }) }}
					replace
				/>
			);
		}
		return (
			<Panes>
				<You />
			</Panes>
		);
	},
});

/** On a phone, Home: the Personal Assistant, the projects and the pinned bots. */
export const homeRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/home",
	component: () => {
		const wide = useMediaQuery(SIDE_BY_SIDE);
		if (wide) return <Navigate from="/$workspace" to="." search={true} replace />;
		return <MobileHome />;
	},
});
