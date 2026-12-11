import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import type { Bot, Workspace, WorkspacePermissions } from "@sugabots/contracts";
import { useQuery } from "@tanstack/react-query";
import { createRoute, Navigate, Outlet, useMatch, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { botsQuery, useBots } from "@/lib/bots.ts";
import { useComputerAccess } from "@/lib/computer-providers.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { settingsSearchValue, validateSettingsSearch } from "@/lib/open-settings.ts";
import { useProjects } from "@/lib/projects.ts";
import { loadFailure } from "@/lib/query.ts";
import { useWorkspace, useWorkspaceStanding, useWorkspaces } from "@/lib/workspace.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { BotWheel } from "@/shell/BotWheel.tsx";
import { LoadFailure } from "@/shell/LoadFailure.tsx";
import { MobileHome } from "@/shell/MobileHome.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { Panes, Shell } from "@/shell/Shell.tsx";
import { Splash } from "@/shell/Splash.tsx";
import { You } from "@/shell/You.tsx";
import { Button } from "@/ui/button.tsx";
import {
	Combobox,
	ComboboxCollection,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxGroup,
	ComboboxInput,
	ComboboxItem,
	ComboboxLabel,
	ComboboxList,
	ComboboxSeparator,
	ComboboxValue,
} from "@/ui/combobox.tsx";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/ui/empty.tsx";
import { EmptyState } from "@/ui/empty-state.tsx";
import { NewChatPage, preloadChatScreensForWideLayout } from "./chat.tsx";
import { requireSignedIn, rootRoute } from "./root.tsx";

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
		.sort((one, other) => Number(other.pinned) - Number(one.pinned));
	const bot = talkable.find((one) => one.id === chosenId) ?? talkable[0];
	if (!bot) {
		return (
			<Panes>
				<Empty>
					<EmptyHeader>
						<EmptyTitle>No bots yet</EmptyTitle>
						<EmptyDescription>Make a bot to start a chat with it.</EmptyDescription>
					</EmptyHeader>
					{newBot.start && (
						<EmptyContent>
							<Button onClick={newBot.start}>New bot</Button>
						</EmptyContent>
					)}
				</Empty>
				{newBot.dialog}
			</Panes>
		);
	}
	return (
		<Panes>
			<NewChatPage
				owner={{ bot }}
				aroundFace={(face) => (
					<BotWheel bots={talkable} chosen={bot} onChoose={setChosenId}>
						{face}
					</BotWheel>
				)}
				heading={
					<>
						What can <BotPicker bots={talkable} chosen={bot} onChoose={setChosenId} /> help you
						with?
					</>
				}
			/>
		</Panes>
	);
}

/** Bots under a heading in the picker. */
interface BotGroup {
	value: string;
	items: readonly Bot[];
}

/**
 * Which bot the home page's new chat is with: its name in the heading, which
 * opens the bots to find another by name, the pinned ones, then the others.
 */
function BotPicker({
	bots,
	chosen,
	onChoose,
}: {
	bots: readonly Bot[];
	chosen: Bot;
	onChoose: (botId: string) => void;
}) {
	const groups: BotGroup[] = [
		{ value: "Pinned", items: bots.filter((bot) => bot.pinned) },
		{ value: "Other bots", items: bots.filter((bot) => !bot.pinned) },
	].filter((group) => group.items.length > 0);
	return (
		<Combobox
			items={groups}
			value={chosen}
			onValueChange={(bot: Bot | null) => bot && onChoose(bot.id)}
			itemToStringLabel={(bot: Bot) => bot.name}
		>
			{/*
			 * A word in the heading, so it keeps the heading's type and is marked as a link is.
			 * Base UI's own trigger, as the stock one adds a chevron the underline makes unneeded.
			 */}
			<ComboboxPrimitive.Trigger
				aria-label="Bot"
				className="cursor-pointer rounded-md underline decoration-2 decoration-muted-foreground underline-offset-6 outline-none hover:decoration-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
			>
				<ComboboxValue />
			</ComboboxPrimitive.Trigger>
			{/* The list is otherwise as wide as the name, which is shorter than many bots'. */}
			<ComboboxContent className="w-64">
				<ComboboxInput showTrigger={false} aria-label="Find a bot" placeholder="Find a bot" />
				<ComboboxEmpty>No bots found.</ComboboxEmpty>
				<ComboboxList>
					{(group: BotGroup, index: number) => (
						<ComboboxGroup key={group.value} items={group.items}>
							{index > 0 && <ComboboxSeparator />}
							<ComboboxLabel>{group.value}</ComboboxLabel>
							<ComboboxCollection>
								{(bot: Bot) => (
									<ComboboxItem key={bot.id} value={bot}>
										<BotOption bot={bot} />
									</ComboboxItem>
								)}
							</ComboboxCollection>
						</ComboboxGroup>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

function BotOption({ bot }: { bot: Bot }) {
	return (
		<>
			<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={16} />
			{bot.name}
		</>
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
			<EmptyState title="Workspace not found">
				It may have been deleted, or you're not a member of it.
			</EmptyState>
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
