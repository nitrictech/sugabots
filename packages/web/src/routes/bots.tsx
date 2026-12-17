import { type Bot, botLabel, type ChatDetails } from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import {
	createRoute,
	Link,
	Outlet,
	redirect,
	useMatchRoute,
	useRouter,
} from "@tanstack/react-router";
import { botsQuery, useBotAtAddress, useOpenBot } from "@/lib/bots.ts";
import { chatQuery } from "@/lib/chat-query.ts";
import { CHAT_NOT_FOUND_REASON, prefetchChat, useBotChatPlace } from "@/lib/chats.ts";
import { API_DID_NOT_ANSWER } from "@/lib/failure.ts";
import { botAutomationsLink, botConnectorsLink, botSettingsLink, chatLink } from "@/lib/links.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { projectsQuery } from "@/lib/projects.ts";
import { workspacesQuery } from "@/lib/workspace.ts";
import { FilesPage } from "@/screens/Files.tsx";
import { BotsDirectory } from "@/shell/BotsDirectory.tsx";
import { LoadFailure } from "@/shell/LoadFailure.tsx";
import { MobileOwner } from "@/shell/MobileHome.tsx";
import { OwnerNotFound } from "@/shell/OwnerNotFound.tsx";
import { Panes } from "@/shell/Shell.tsx";
import { Splash } from "@/shell/Splash.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import {
	ChatPage,
	ChatScreen,
	chatLoaderDeps,
	NewChatPage,
	preloadChatScreensForWideLayout,
	RoutedChat,
	type SearchChange,
} from "./chat.tsx";
import { useBotRouteOwner } from "./owner.ts";
import {
	type ChatSearch,
	decodeRouteId,
	oldRunAddress,
	redirectRunPageAddress,
	validateChatSearch,
	validateFileSearch,
} from "./search.ts";
import { shellRoute } from "./workspace.tsx";

/** Every bot the member reaches, pinning them to the sidebar, and making another. */
export const botsRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/bots",
	component: () => (
		<Panes>
			<BotsDirectory />
		</Panes>
	),
});

export const botRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/bots/$bot",
	loader: preloadChatScreensForWideLayout,
	component: BotRoute,
});

/** A bot's page beside the sidebar. */
function BotRoute() {
	const { bot: address } = botRoute.useParams();
	const { bot, error } = useBotAtAddress(address);
	const opening = useOpenBot(bot);
	const matchRoute = useMatchRoute();
	const onAutomations = Boolean(
		matchRoute({ to: "/$workspace/bots/$bot/automations", fuzzy: true }),
	);
	const onConnectors = Boolean(matchRoute({ to: "/$workspace/bots/$bot/connectors", fuzzy: true }));
	const onSettings = Boolean(matchRoute({ to: "/$workspace/bots/$bot/settings" }));
	if (!bot || opening.error) return <OwnerNotFound kind="bot" error={error ?? opening.error} />;
	if (opening.pending) return <Splash />;
	// Someone else's personal bot, which an administrator sees listed: it exists, and they may
	// delete it from its settings and pause its automations, though its chats, what its
	// automations posted and the rest of its settings are not theirs.
	const { resources } = bot.permissions;
	const seesAutomations = resources.manageAutomations || resources.pauseAutomations;
	const seesConnectors =
		resources.manageConnectors || (!resources.readHistory && resources.openSettings);
	const managing =
		(seesAutomations && onAutomations) ||
		(seesConnectors && onConnectors) ||
		(resources.openSettings && onSettings);
	if (!resources.readHistory && !managing) {
		return (
			<Panes>
				<EmptyState
					title={bot.name}
					actions={
						<>
							{resources.openSettings && (
								<Link {...botSettingsLink(bot)} className="text-primary underline">
									Open its settings
								</Link>
							)}
							{seesConnectors && (
								<Link {...botConnectorsLink(bot)} className="text-primary underline">
									Open its connectors
								</Link>
							)}
							{seesAutomations && (
								<Link {...botAutomationsLink(bot)} className="text-primary underline">
									Open its automations
								</Link>
							)}
						</>
					}
				>
					This is someone else's personal bot, so its chats are theirs alone.
				</EmptyState>
			</Panes>
		);
	}
	return (
		<Panes>
			<Outlet />
		</Panes>
	);
}

/**
 * A bot opened without a chat chosen: on a phone, its sidebar as a page, to
 * pick from, as a project's is; on a wider screen, starting a chat with it
 * from its first message, whether or not it has chats, which are in its
 * sidebar, as a project's index does with its default bot.
 */
export const botIndexRoute = createRoute({
	getParentRoute: () => botRoute,
	path: "/",
	component: () => {
		const { bot } = useBotAtAddress(botIndexRoute.useParams().bot);
		const wide = useMediaQuery(SIDE_BY_SIDE);
		if (!bot) return null;
		return wide ? <BotNewChat bot={bot} /> : <MobileOwner owner={{ bot }} />;
	},
});

/** Starting a chat with the bot, from its first message. */
export const botNewChatRoute = createRoute({
	getParentRoute: () => botRoute,
	path: "/new",
	component: () => {
		const { bot } = useBotAtAddress(botNewChatRoute.useParams().bot);
		return bot ? <BotNewChat bot={bot} /> : null;
	},
});

/** Starting a chat with `bot` from its first message. */
function BotNewChat({ bot }: { bot: Bot }) {
	if (bot.deleted)
		return (
			<EmptyState title={botLabel(bot)}>
				{bot.name} has been deleted. Your chats, files and settings are still here and private to
				you. {bot.name} can no longer reply or run automations. No other bot gets access to your
				work.
			</EmptyState>
		);
	return <NewChatPage key={bot.id} owner={{ bot }} />;
}

/** One of the bot's chats, or one of its automations' feeds. */
export const chatRoute = createRoute({
	getParentRoute: () => botRoute,
	path: "/chats/$chat",
	params: { parse: ({ chat }) => ({ chat: decodeRouteId(chat) }) },
	validateSearch: (search: Record<string, unknown>) => validateChatSearch(search),
	beforeLoad: redirectRunPageAddress,
	preloadStaleTime: 0,
	loaderDeps: chatLoaderDeps,
	loader: ({ context, params, deps }) => {
		prefetchChat(context.queries, params.chat, deps.target);
		return ChatPage.preload();
	},
	component: () => {
		const { bot: address, chat } = chatRoute.useParams();
		const navigate = chatRoute.useNavigate();
		const search = chatRoute.useSearch();
		const { bot } = useBotAtAddress(address);
		return bot ? (
			<BotChatScreen
				bot={bot}
				chatId={chat}
				search={search}
				navigate={(change) => void navigate(change)}
			/>
		) : null;
	},
});

/** One of the bot `bot`'s chats or automations' feeds at its own address; see `RoutedChat`. */
function BotChatScreen({
	bot,
	chatId,
	search,
	navigate,
}: {
	bot: Bot;
	chatId: string;
	search: ChatSearch;
	navigate: (change: SearchChange) => void;
}) {
	return (
		<ChatScreen place={useBotChatPlace(bot, chatId)}>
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

export const botFilesRoute = createRoute({
	getParentRoute: () => botRoute,
	path: "/files",
	component: () => {
		const owner = useBotRouteOwner();
		return owner ? <FilesPage key={owner.bot.id} owner={owner} /> : null;
	},
});

export const botFileRoute = createRoute({
	getParentRoute: () => botRoute,
	path: "/files/$file",
	params: { parse: ({ file }) => ({ file: decodeRouteId(file) }) },
	validateSearch: (search: Record<string, unknown>) => validateFileSearch(search),
	component: () => {
		const owner = useBotRouteOwner();
		const { file } = botFileRoute.useParams();
		const { version } = botFileRoute.useSearch();
		return owner ? <FilesPage owner={owner} selectedId={file} version={version} /> : null;
	},
});

/**
 * A chat by its id alone, as a notification or a brief names it, which goes on
 * to its address: its project's, or its bot's, keeping what the address opens
 * with it.
 */
export const chatByIdRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/chats/$chat",
	params: { parse: ({ chat }) => ({ chat: decodeRouteId(chat) }) },
	validateSearch: (search: Record<string, unknown>) => validateChatSearch(search),
	beforeLoad: async ({ context: { queries }, params, search, location }) => {
		await redirectRunPageAddress({ location, context: { queries }, params });
		let chat: ChatDetails["chat"];
		try {
			chat = (await queries.fetchQuery({ ...chatQuery(params.chat), staleTime: 0 })).chat;
		} catch (error) {
			return isApiFailure(error) && error._tag === "NotFound"
				? { title: "Chat not found", reason: CHAT_NOT_FOUND_REASON }
				: { title: "Couldn't load this chat", reason: API_DID_NOT_ANSWER };
		}
		const workspaces = await queries.ensureQueryData(workspacesQuery);
		const workspace = workspaces.find((one) => one.slug === params.workspace);
		if (!workspace || workspace.id !== chat.workspaceId)
			return { title: "Chat not found", reason: CHAT_NOT_FOUND_REASON };
		const [projects, bots] = await Promise.all([
			queries.ensureQueryData(projectsQuery(workspace.id)),
			queries.ensureQueryData(botsQuery(workspace.id)),
		]);
		const project = projects.find((one) => one.id === chat.projectId);
		const bot = bots.find((one) => one.id === chat.botId);
		// A run's chat opens as a chat, as any other does.
		const chatId = chat.id;
		if (project) throw redirect({ ...chatLink({ project, chatId }), search, replace: true });
		if (bot) throw redirect({ ...chatLink({ bot, chatId }), search, replace: true });
		return { title: "Chat not found", reason: CHAT_NOT_FOUND_REASON };
	},
	errorComponent: function ChatLookupFailure({ error }) {
		const router = useRouter();
		return (
			<LoadFailure
				title="Couldn't load your workspace"
				error={error}
				retry={() => router.invalidate()}
			/>
		);
	},
	component: function ChatNotFound() {
		const { title, reason } = chatByIdRoute.useRouteContext();
		return (
			<Panes>
				<EmptyState title={title}>{reason}</EmptyState>
			</Panes>
		);
	},
});

export const legacyNotificationChatRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/activity/$place/$chat",
	beforeLoad: ({ params: { workspace, chat }, location }) => {
		const { threadPage, ...search } = location.search as Record<string, unknown>;
		const run = oldRunAddress({ nestedChatPage: threadPage });
		throw redirect({
			to: "/$workspace/chats/$chat",
			params: { workspace, chat },
			search: {
				...validateChatSearch(search),
				...(run && run.chatId !== chat ? { nestedChatPage: run.chatId } : {}),
			},
			replace: true,
		});
	},
});
