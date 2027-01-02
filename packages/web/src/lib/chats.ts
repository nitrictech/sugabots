import type {
	AttentionCounts,
	AttentionMark,
	AutomationUpdate,
	Bot,
	ChatDetails,
	ChatMessageItem,
	ChatMessagesPage,
	ChatPageQuery,
	CurrentUser,
	FilePart,
	ListedChat,
	Message,
	MessageReplyTo,
	NewMessage,
	Project,
	ProjectChatList,
	Run,
} from "@sugabots/contracts";
import type { InputOf } from "@sugabots/contracts/operations";
import {
	type InfiniteData,
	infiniteQueryOptions,
	type QueryClient,
	queryOptions,
	skipToken,
	useInfiniteQuery,
	useIsMutating,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Effect, Schema } from "effect";
import { useEffect, useEffectEvent, useRef } from "react";
import { v4 as uuidv4 } from "uuid";
import { client } from "@/api.ts";
import {
	AUTOMATIONS_KEY,
	pollWhileAutomationsRun,
	projectRunsKey,
	refreshProjectRuns,
	useAutomationActions,
} from "@/lib/automations.ts";
import { readStored, readStoredJson, writeStored } from "@/lib/browser-storage.ts";
import { chatQuery } from "@/lib/chat-query.ts";
import type { ComposerAttachment } from "@/lib/composer-attachments.ts";
import { readDraftFiles, writeDraftFiles } from "@/lib/draft-files.ts";
import { isAccessDenied } from "@/lib/failure.ts";
import { findProject, useProjects } from "@/lib/projects.ts";
import { refreshAfterChange } from "@/lib/query.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { browserTimeZone } from "@/lib/time-zones.ts";
import { useWorkspace } from "@/lib/workspace.ts";

const PAGE_SIZE = 30;

/** Run titles have a stored UTC suffix. The run intro already shows when it began in local time. */
export function chatTitle(details: ChatDetails): string {
	return details.automationRun?.automationName ?? details.chat.title;
}

/*
 * The keys of the queries below. Each takes its scope from the widest part to
 * the narrowest, and a shorter key matches every query under it, so
 * `projectChatsKey(workspaceId)` refreshes every project's list there.
 */

export const projectChatsKey = (...scope: [workspaceId?: string, projectId?: string]) => [
	"project-chats",
	...scope,
];
const attentionCountsKey = (...scope: [workspaceId?: string]) => ["attention-counts", ...scope];
const attentionMarksKey = (workspaceId: string | undefined) => ["attention-marks", workspaceId];
const workspaceApprovalsKey = (...scope: [workspaceId?: string]) => [
	"workspace-approvals",
	...scope,
];
const chatMessagesKey = (...scope: [chatId?: string]) => ["chat-messages", ...scope];
const optimisticMessagesKey = (chatId: string | undefined) => ["optimistic-messages", chatId];
const automationFeedKey = (workspaceId: string | undefined, automationId: string) => [
	"automation-feed",
	workspaceId,
	automationId,
];

/**
 * A project's chats, the newest message first, and its automations, by the
 * project's id: a bot's are its default project's.
 */
export function projectChatsQuery(workspaceId: string | undefined, projectId: string | undefined) {
	return queryOptions({
		queryKey: projectChatsKey(workspaceId, projectId),
		meta: { discardOnAccessDenied: true },
		queryFn:
			workspaceId && projectId
				? ({ signal }) =>
						Effect.runPromise(client.api.chats.projectChats({ params: { projectId } }), { signal })
				: skipToken,
		refetchInterval: (query) => pollWhileAutomationsRun(query.state.data?.automations),
	});
}

/**
 * A project's chats, the newest message first, and its
 * automations, by its id; a bot's by its default project's. Read again while
 * one of its automations runs. Nothing is asked while it is undefined.
 */
export function useProjectChats(projectId: string | undefined) {
	return useQuery(projectChatsQuery(useWorkspace().workspace?.id, projectId));
}

/** A refused chat can still be listed in a history read before the refusal. */
export function removeChatFromLists(
	queries: QueryClient,
	queryKey: ReturnType<typeof projectChatsKey>,
	chatId: string,
) {
	queries.setQueriesData<ProjectChatList>({ queryKey }, (list) => {
		if (!list?.chats.some(({ chat }) => chat.id === chatId)) return undefined;
		return { ...list, chats: list.chats.filter(({ chat }) => chat.id !== chatId) };
	});
}

/** Whether an open chat waits on the viewer: a tool call for them to approve, or a mention of them. */
export function needsViewer(row: ListedChat): boolean {
	return row.chat.resolvedAt === null && (row.needsApproval || row.mentionsYou);
}

/** When a chat last had something in it: its newest message, else when it was started. */
export function lastMovedAt(row: ListedChat): number {
	return Date.parse(row.lastMessageAt ?? row.chat.createdAt);
}

/** How a project stands while the attention marks have nothing for it, or have not loaded. */
const NO_ATTENTION_MARK: AttentionMark = {
	unreadMessages: 0,
	needsApproval: false,
	failedAutomations: 0,
};

/**
 * How each project stands for the sidebar, by its id: its unread messages,
 * whether any chat waits on the member, and how many of its
 * automations are failing unseen. A bot's is its default project's.
 */
export function useAttentionMarks(): {
	attentionMarkOf: (projectId: string | null) => AttentionMark;
} {
	const workspaceId = useWorkspace().workspace?.id;
	const { data } = useQuery({
		queryKey: attentionMarksKey(workspaceId),
		queryFn: workspaceId
			? ({ signal }) =>
					Effect.runPromise(
						client.api.chats.attentionMarks({ params: { workspace: workspaceId } }),
						{ signal },
					)
			: skipToken,
	});
	return {
		attentionMarkOf: (projectId) => (projectId && data?.projects[projectId]) || NO_ATTENTION_MARK,
	};
}

/**
 * The approvals across the workspace: those waiting on the member, and the
 * latest answered.
 */
export function useWorkspaceApprovals() {
	const workspaceId = useWorkspace().workspace?.id;
	return useQuery({
		queryKey: workspaceApprovalsKey(workspaceId),
		queryFn: workspaceId
			? ({ signal }) =>
					Effect.runPromise(client.api.chats.approvals({ params: { workspace: workspaceId } }), {
						signal,
					})
			: skipToken,
	});
}

/** How much waits for the member while the counts are loading: nothing. */
const NO_ATTENTION: AttentionCounts = {
	waitingApprovals: 0,
	unreadForYou: 0,
};

/**
 * How much in the workspace is waiting for the member, which the app's badge
 * and the Approvals tab count.
 */
export function useAttentionCounts(): AttentionCounts {
	const workspaceId = useWorkspace().workspace?.id;
	const { data } = useQuery({
		queryKey: attentionCountsKey(workspaceId),
		queryFn: workspaceId
			? ({ signal }) =>
					Effect.runPromise(client.api.chats.attention({ params: { workspace: workspaceId } }), {
						signal,
					})
			: skipToken,
	});
	return data ?? NO_ATTENTION;
}

/**
 * Records that the member has read the chat up to its newest message, and
 * clears its dot and its count in the sidebar.
 */
export function useMarkChatRead(chatId: string | undefined) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return useMutation({
		mutationFn: () =>
			chatId
				? Effect.runPromise(client.api.chats.markRead({ params: { chatId } }))
				: Promise.resolve(),
		onSuccess: () => refreshListsAndAttention(queries, workspaceId),
	});
}

/**
 * Marks the chat read while the member can see `newest`, its latest item: the
 * window has focus and `latestInView` holds. Checks when it opens, when
 * `newest` arrives or finishes, when `latestInView` turns true, and when the
 * window gains focus.
 *
 * Focus, not visibility: a window beside the one being worked in is visible,
 * and what arrives there is unseen until the member comes back to it.
 */
export function useMarkReadWhileSeen(
	chatId: string | undefined,
	newest: ChatMessageItem | undefined,
	latestInView: boolean,
	oldestWritingId: string | undefined,
	runState?: Run["state"],
) {
	const { mutate } = useMarkChatRead(chatId);
	const seen =
		chatId && newest && latestInView
			? `${chatId}:${readRevision(newest)}:${oldestWritingId ?? ""}:${runState ?? ""}`
			: undefined;
	useWhileFocused(seen, () => mutate());
}

/**
 * Calls `act` while the window has focus and `seen` names something to act
 * on: at once for each new `seen`, and again each time the window regains
 * focus. Nothing while `seen` is undefined.
 */
function useWhileFocused(seen: string | undefined, act: () => void) {
	const actNow = useEffectEvent(act);
	useEffect(() => {
		if (seen === undefined) return;
		const actIfFocused = () => {
			if (document.hasFocus()) actNow();
		};
		actIfFocused();
		window.addEventListener("focus", actIfFocused);
		return () => window.removeEventListener("focus", actIfFocused);
	}, [seen]);
}

/**
 * What marking a chat read waits on in `item`: a message's id and status, so
 * a reply arriving on the token stream marks it once when it arrives and once when it
 * finishes, not at every word.
 */
function readRevision(item: ChatMessageItem): string {
	if (item.kind === "message") return `${item.message.id}:${item.message.status}`;
	// A run seen while it runs is read again once it ends.
	return item.kind === "run" ? `${item.id}:${item.state}` : item.id;
}

function attentionKeys(workspaceId: string | undefined) {
	return [attentionMarksKey(workspaceId), attentionCountsKey(workspaceId)];
}

/** Fetches again what shows which chats are unread or resolved: the lists, the sidebar and the app's badge. */
export function refreshListsAndAttention(queries: QueryClient, workspaceId: string | undefined) {
	const keys = [projectChatsKey(workspaceId), ...attentionKeys(workspaceId)];
	return Promise.all(keys.map((queryKey) => queries.invalidateQueries({ queryKey })));
}

/**
 * Fetches every workspace's approvals again, for a request answered
 * where its workspace is not known.
 */
export function refreshEveryWorkspaceApprovals(queries: QueryClient) {
	return Promise.all([
		queries.invalidateQueries({ queryKey: workspaceApprovalsKey() }),
		queries.invalidateQueries({ queryKey: attentionCountsKey() }),
	]);
}

function workspaceSummaryKeys(workspaceId: string) {
	return [...attentionKeys(workspaceId), workspaceApprovalsKey(workspaceId)];
}

/** A revocation doesn't name the affected project. Keep its titles hidden until access is confirmed. */
export function resetWorkspaceHistory(queries: QueryClient, workspaceId: string) {
	void queries.resetQueries({ queryKey: projectChatsKey(workspaceId) });
	for (const key of [...workspaceSummaryKeys(workspaceId), [AUTOMATIONS_KEY]]) {
		void refreshAfterChange(queries, key);
	}
}

/** Reads the lists affected by workspace events, including the runs of each affected project. */
export function refreshAfterChatChange(
	queries: QueryClient,
	workspaceId: string,
	runProjects: ReadonlySet<string> | "allAutomations" = new Set(),
) {
	const runs =
		runProjects === "allAutomations"
			? [[AUTOMATIONS_KEY]]
			: Array.from(runProjects, projectRunsKey);
	const keys = [projectChatsKey(workspaceId), ...workspaceSummaryKeys(workspaceId), ...runs];
	return Promise.all(keys.map((key) => refreshAfterChange(queries, key)));
}

/**
 * Whose a chat is: a project members made, for its chats and its
 * automations' feeds; or a bot, for its own, which are its default project's.
 * That project is hidden and has no address of its own, so the place names the bot.
 */
export type ChatLocation = ResourceOwner;

/** The bot a place's chat is with, if any. */
export function placeBot(place: ChatLocation): Bot | undefined {
	return "bot" in place ? place.bot : undefined;
}

/**
 * Where the chat `chatId` is, in the project at `projectSlug`;
 * `undefined` when there is none or it is not one in that project.
 */
export function useProjectChatPlace(
	projectSlug: string,
	chatId: string | undefined,
): { found: { project: Project } | undefined; isPending: boolean; error: unknown } {
	const projects = useProjects();
	const project = findProject(projects.data, projectSlug);
	const { inProject, isPending, error } = useChatInProject(project?.id, chatId);
	return {
		found: project && inProject ? { project } : undefined,
		isPending: projects.isPending || isPending,
		error: projects.error ?? error,
	};
}

/**
 * Where the chat `chatId` is when it is one of the bot
 * `bot`'s: one of its chats or automations; `undefined` when it is
 * not.
 */
export function useBotChatPlace(
	bot: Bot,
	chatId: string | undefined,
): { found: { bot: Bot } | undefined; isPending: boolean; error: unknown } {
	const { inProject, isPending, error } = useChatInProject(
		bot.defaultProjectId ?? undefined,
		chatId,
	);
	return { found: inProject ? { bot } : undefined, isPending, error };
}

/**
 * Whether the chat `chatId` is in the project `projectId`, a
 * bot's default one or one members made: one of its chats or automations'
 * feeds. A chat fetched by the route can establish its place before the
 * project's list arrives, or when it was started since the list was read.
 */
function useChatInProject(
	projectId: string | undefined,
	chatId: string | undefined,
): { inProject: boolean; isPending: boolean; error: unknown } {
	const workspaceId = useWorkspace().workspace?.id;
	const queries = useQueryClient();
	const list = useQuery(projectChatsQuery(workspaceId, projectId));
	// Keep the route subscribed even when listed so a change in access can reverse a refusal.
	const details = useQuery({
		...chatQuery(chatId),
		enabled: !!projectId && !!chatId && !!workspaceId,
	});
	const listed =
		list.data?.chats.some((item) => item.chat.id === chatId) ||
		list.data?.automations.some((item) => item.chat?.id === chatId) ||
		false;
	const refused = isAccessDenied(details.error);
	useEffect(() => {
		if (refused && listed && chatId) {
			removeChatFromLists(queries, projectChatsKey(workspaceId, projectId), chatId);
		}
	}, [queries, workspaceId, projectId, chatId, listed, refused]);
	if (isAccessDenied(list.error) || refused) {
		return { inProject: false, isPending: false, error: undefined };
	}
	const chat = details.data?.chat;
	const inProject =
		listed ||
		(details.isSuccess &&
			(!details.isStale || details.isFetchedAfterMount) &&
			chat !== undefined &&
			chat.id === chatId &&
			chat.workspaceId === workspaceId &&
			chat.kind !== "system_chat" &&
			chat.projectId === projectId);
	return {
		inProject,
		isPending:
			!inProject &&
			(list.isPending || (!!projectId && !!chatId && (details.isPending || details.isFetching))),
		error: list.error ?? details.error,
	};
}

/**
 * The automation's feed: read from its project's list, `projectId`, when given
 * and it has one, and otherwise opened with a request.
 */
export function useOpenAutomationFeed(projectId: string | undefined, automationId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return useQuery({
		queryKey: automationFeedKey(workspaceId, automationId),
		queryFn: workspaceId
			? async ({ signal }) => {
					const listed = projectId
						? (
								await queries.ensureQueryData(projectChatsQuery(workspaceId, projectId))
							).automations.find((item) => item.automation.id === automationId)?.chat
						: undefined;
					return (
						listed ??
						Effect.runPromise(
							client.api.chats.openAutomationFeed({
								params: { workspace: workspaceId, automationId },
							}),
							{ signal },
						)
					);
				}
			: skipToken,
	});
}

/**
 * Starts loading the chat an address names: as its page first loads,
 * and for a link the pointer is on, so it is on screen when the click lands.
 * A failure is left for the screen's own queries to meet and show.
 */
export function prefetchChat(queries: QueryClient, chatId: string, target?: ChatPageTarget): void {
	void queries.prefetchInfiniteQuery(chatMessagesQuery(chatId, target));
	void queries.prefetchQuery(chatQuery(chatId));
}

type ChatPageTarget = { message: string };

/** The chat's pages, newest page first, starting at a linked item or at the latest. */
function chatMessagesQuery(chatId: string | undefined, target?: ChatPageTarget) {
	const firstPage: Omit<ChatPageQuery, "limit"> = target ?? {};
	return infiniteQueryOptions({
		queryKey: target ? [...chatMessagesKey(chatId), target] : chatMessagesKey(chatId),
		meta: { discardOnAccessDenied: true },
		queryFn: chatId
			? ({ pageParam, signal }) =>
					Effect.runPromise(
						client.api.chats.messages({
							params: { chatId },
							query: { limit: PAGE_SIZE, ...pageParam },
						}),
						{ signal },
					)
			: skipToken,
		initialPageParam: firstPage,
		getNextPageParam: (page) => (page?.nextCursor ? { cursor: page.nextCursor } : undefined),
		getPreviousPageParam: (page) => (page?.newerCursor ? { after: page.newerCursor } : undefined),
	});
}

/**
 * Takes out of the chat's loaded pages each reply its turn removed, as a turn
 * that stays silent removes its empty reply: one still being written there
 * that `latest`, the chat's newest messages as fetched since, no longer holds.
 */
export function removeRepliesGoneFromTimeline(
	queries: QueryClient,
	chatId: string,
	latest: readonly Message[],
): void {
	const oldestLatest = latest[0]?.createdAt;
	const stillThere = new Set(latest.map((message) => message.id));
	const gone = (item: ChatMessageItem) =>
		item.kind === "message" &&
		item.message.status === "writing" &&
		!stillThere.has(item.message.id) &&
		(oldestLatest === undefined || item.message.createdAt >= oldestLatest);
	queries.setQueriesData<InfiniteData<ChatMessagesPage | undefined>>(
		{ queryKey: chatMessagesKey(chatId) },
		(timeline) =>
			timeline && {
				...timeline,
				pages: timeline.pages.map(
					(page) => page && { ...page, items: page.items.filter((item) => !gone(item)) },
				),
			},
	);
}

/**
 * The message as the cache holds it: from its chat's details, else from the
 * chat's loaded pages, which a message older than the details' newest may
 * only be in.
 */
export function findCachedMessage(
	queries: QueryClient,
	message: Pick<Message, "id" | "chatId">,
): Message | undefined {
	const inDetails = queries
		.getQueryData<ChatDetails>(chatQuery(message.chatId).queryKey)
		?.messages.find(({ id }) => id === message.id);
	if (inDetails) return inDetails;
	const timelines = queries.getQueriesData<InfiniteData<ChatMessagesPage | undefined>>({
		queryKey: chatMessagesKey(message.chatId),
	});
	for (const [, timeline] of timelines) {
		for (const page of timeline?.pages ?? []) {
			const item = page?.items.find(
				(item) => item.kind === "message" && item.message.id === message.id,
			);
			if (item?.kind === "message") return item.message;
		}
	}
	return undefined;
}

/**
 * Applies `update` to the message wherever the cache holds it: its chat's
 * details, and the chat's loaded pages. A change made to only one of them is
 * lost for a message the other holds alone, or shown only until the one
 * shown over it is fetched again.
 */
export function updateCachedMessage(
	queries: QueryClient,
	message: Pick<Message, "id" | "chatId">,
	update: (message: Message) => Message,
): void {
	const updateIfSame = (current: Message) =>
		current.id === message.id ? update(current) : current;
	queries.setQueryData<ChatDetails>(chatQuery(message.chatId).queryKey, (details) =>
		details ? { ...details, messages: details.messages.map(updateIfSame) } : details,
	);
	queries.setQueriesData<InfiniteData<ChatMessagesPage | undefined>>(
		{ queryKey: chatMessagesKey(message.chatId) },
		(timeline) =>
			timeline && {
				...timeline,
				pages: timeline.pages.map(
					(page) =>
						page && {
							...page,
							items: page.items.map((item) =>
								item.kind === "message" ? { ...item, message: updateIfSame(item.message) } : item,
							),
						},
				),
			},
	);
}

export function useChatMessages(chatId: string | undefined, target?: ChatPageTarget) {
	const query = useInfiniteQuery(chatMessagesQuery(chatId, target));
	const items = query.data?.pages
		.slice()
		.reverse()
		.flatMap((page) => page?.items ?? []);
	return { ...query, items: items ?? [] };
}

/**
 * A message to send, with the whole quote it answers and the files it
 * attaches, so it shows both before the API answers.
 */
type MessageToSend = Omit<NewMessage, "replyTo" | "attachments"> & {
	replyTo?: MessageReplyTo;
	files?: readonly FilePart[];
};

export function useSendMessage(chatId: string, signedIn: CurrentUser) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return useMutation({
		mutationFn: async ({ replyTo, files = [], ...message }: MessageToSend) => {
			const payload: NewMessage = {
				...message,
				timeZone: browserTimeZone(),
				...(replyTo && { replyTo: replyTo.id }),
				...(files.length > 0 && { attachments: files.map((file) => file.id) }),
			};
			return Effect.runPromise(client.api.chats.send({ params: { chatId }, payload }));
		},
		onMutate: async (input) => {
			await queries.cancelQueries({ queryKey: chatMessagesKey(chatId) });
			const details = queries.getQueryData<ChatDetails>(chatQuery(chatId).queryKey);
			const author = details?.membersReachingProject.find((member) => member.id === signedIn.id);
			const optimistic: ChatMessageItem = {
				kind: "message",
				message: {
					id: input.retryKey,
					retryKey: input.retryKey,
					chatId,
					author: author ?? {
						kind: "member",
						id: signedIn.id,
						name: signedIn.name,
						email: signedIn.email,
						image: signedIn.image ?? null,
						handle: "",
					},
					status: "complete",
					parts: [
						...(input.message === "" ? [] : [{ type: "text" as const, text: input.message }]),
						...(input.files ?? []),
					],
					content: input.message,
					...(input.replyTo ? { replyTo: input.replyTo } : {}),
					createdAt: timestampAfter(details?.messages ?? []),
				},
			};
			queries.setQueryData(optimisticMessagesKey(chatId), (items: ChatMessageItem[] = []) => [
				...items,
				optimistic,
			]);
		},
		onSettled: async (_result, _error, input) => {
			queries.setQueryData<ChatMessageItem[]>(optimisticMessagesKey(chatId), (items) =>
				items?.filter((item) => item.kind !== "message" || item.message.id !== input.retryKey),
			);
			// Posting reopens a resolved run's chat, which moves it among its project's runs.
			const details = queries.getQueryData<ChatDetails>(chatQuery(chatId).queryKey);
			const runProjectId = details?.automationRun ? details.chat.projectId : null;
			await Promise.all([
				queries.invalidateQueries({ queryKey: chatMessagesKey(chatId) }),
				queries.invalidateQueries({ queryKey: chatQuery(chatId).queryKey }),
				queries.invalidateQueries({ queryKey: projectChatsKey(workspaceId) }),
				runProjectId && refreshProjectRuns(queries, runProjectId),
			]);
		},
	});
}

/** What a new chat's composer says when its first message was refused or not answered. */
export const CHAT_NOT_STARTED = "Couldn't send your message. Your draft is still here.";

/** The line under "Chat not found". */
export const CHAT_NOT_FOUND_REASON = "It may have been deleted, or you don't have access to it.";

/**
 * How starting a chat from a draft went: started; refused, with the API's
 * failure or a timeout; or not sent, because a start is already on its way or
 * the draft has nothing ready to send.
 */
type ChatStart =
	| { outcome: "started"; chatId: string }
	| { outcome: "refused"; failure: unknown }
	| { outcome: "notSent" };

type FirstMessage = {
	projectId: string;
	draft: string;
	retryKey: string;
	attachments: readonly string[];
	request?: ReviewedRequest;
};

/** What a request a bot suggested needs in its project, and the files it shares there. */
type ReviewedRequest = Pick<InputOf<"chats.startProjectChat">, "requires" | "fileCopies">;

const pendingStart = Schema.Struct({
	signature: Schema.String,
	retryKey: Schema.String.check(Schema.isUUID()),
});

/** Starts a chat with its entire first message, including the ids of its private uploads. */
export function useChatStarter(draftKey?: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	const mutationKey = ["start-chat", draftKey ?? "search"];
	const pendingKey = draftKey && `${draftKey}:pending`;
	const unconfirmed = useRef<typeof pendingStart.Type>(undefined);
	const pending = useIsMutating({ mutationKey }) > 0;
	const startChat = useMutation({
		mutationKey,
		gcTime: 0,
		networkMode: "always",
		mutationFn: ({ projectId, draft, retryKey, attachments, request }: FirstMessage) =>
			Effect.runPromise(
				client.api.chats
					.startProjectChat({
						params: { projectId },
						payload: {
							message: draft.trim(),
							retryKey,
							timeZone: browserTimeZone(),
							...(attachments.length ? { attachments } : {}),
							...request,
						},
					})
					.pipe(Effect.timeout("30 seconds")),
			),
		onSuccess: (_, { draft, retryKey, attachments }) => {
			unconfirmed.current = undefined;
			if (!draftKey || !pendingKey) return;
			// Another tab may already have started a different draft here.
			if (readStoredJson(pendingKey, pendingStart, undefined)?.retryKey !== retryKey) return;
			writeStored(pendingKey, null);
			if (readStored(draftKey) === draft) writeStored(draftKey, null);
			if (attachments.length)
				writeDraftFiles(
					draftKey,
					readDraftFiles(draftKey).filter(
						(file) => !file.uploaded || !attachments.includes(file.uploaded.id),
					),
				);
		},
		onSettled: () => {
			void queries.invalidateQueries({ queryKey: projectChatsKey(workspaceId) });
		},
	});

	function clearRetry() {
		unconfirmed.current = undefined;
		if (pendingKey) writeStored(pendingKey, null);
	}

	async function start({
		projectId,
		draft,
		files = [],
		request,
		retryKey: ownRetryKey,
	}: {
		projectId: string;
		draft: string;
		files?: readonly ComposerAttachment[];
		request?: ReviewedRequest;
		/** For a message to be sent at most once, wherever and however often it is tried. */
		retryKey?: string;
	}): Promise<ChatStart> {
		const attachments = files.flatMap(({ upload }) =>
			upload.state === "uploaded" ? [upload.attachment.id] : [],
		);
		if (
			pending ||
			startChat.isPending ||
			(!draft.trim() && !attachments.length) ||
			attachments.length !== files.length
		)
			return { outcome: "notSent" };
		// The response may have been lost after the server committed the whole message.
		const signature = JSON.stringify([
			projectId,
			draft.trim(),
			attachments,
			...(request ? [request] : []),
		]);
		const previous = pendingKey
			? readStoredJson(pendingKey, pendingStart, unconfirmed.current)
			: unconfirmed.current;
		const retryKey =
			ownRetryKey ?? (previous?.signature === signature ? previous.retryKey : uuidv4());
		unconfirmed.current = { signature, retryKey };
		if (pendingKey && !ownRetryKey) writeStored(pendingKey, JSON.stringify(unconfirmed.current));
		try {
			const { chat } = await startChat.mutateAsync({
				projectId,
				draft,
				attachments,
				retryKey,
				request,
			});
			return { outcome: "started", chatId: chat.id };
		} catch (failure) {
			return { outcome: "refused", failure };
		}
	}

	return {
		start,
		clearRetry,
		isPending: pending || startChat.isPending,
		returningDuringSend: pending && startChat.isIdle,
	};
}

/**
 * Starts the chat in which a bot its maker just made interviews them, when
 * the bot is due one; resolves to the chat, or null.
 */
export function useStartInterview() {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return useMutation({
		mutationFn: (botId: string) =>
			Effect.runPromise(client.api.chats.startInterview({ params: { botId } })),
		onSettled: () => queries.invalidateQueries({ queryKey: projectChatsKey(workspaceId) }),
	});
}

/** Marks the chat resolved, or reopens it. The chat and the lists show it once it has. */
export function useSetResolved(chatId: string, runProjectId?: string) {
	const queries = useQueryClient();
	const refresh = useRefreshChat(chatId);
	return useMutation({
		mutationFn: (resolved: boolean) =>
			Effect.runPromise(
				client.api.chats.setResolved({ params: { chatId }, payload: { resolved } }),
			),
		// A run's chat is listed with its automation's runs, which are read again too.
		onSettled: () =>
			Promise.all([refresh(), runProjectId && refreshProjectRuns(queries, runProjectId)]),
	});
}

/**
 * What an automation's feed does with its automation: run it again, pause
 * or resume it, choose its bot and rename it.
 * `pending` is shared by every control of the automation on screen, so none
 * starts another change while one is on its way. The feed is fetched again
 * after each; the automation's own actions refresh the lists it is in.
 */
export function useAutomationControls(
	/** Its feed, or undefined where it is controlled without one. */
	chatId: string | undefined,
	automation: { id: string; projectId: string },
) {
	const actions = useAutomationActions();
	const refreshFeed = useRefreshAutomationFeed();
	const mutationKey = ["automation-controls", automation.id];
	const refresh = () => chatId && refreshFeed(chatId);
	const scope = { projectId: automation.projectId, automationId: automation.id };
	const runAgain = useMutation({
		mutationKey,
		mutationFn: () => actions.run.mutateAsync(scope),
		onSuccess: refresh,
	});
	const update = useMutation({
		mutationKey,
		mutationFn: (json: AutomationUpdate) => actions.update.mutateAsync({ ...scope, json }),
		onSuccess: refresh,
	});
	return {
		runAgain: () => runAgain.mutateAsync(),
		setTargetBot: (targetBotId: string | null) => update.mutateAsync({ targetBotId }),
		setPaused: (paused: boolean) => update.mutateAsync({ state: paused ? "paused" : "enabled" }),
		/** Renames the automation, and its feed with it. */
		rename: (name: string) => update.mutateAsync({ name }),
		pending: useIsMutating({ mutationKey }) > 0,
	};
}

/** Stop only this run. The workspace stream reports when its last turn ends. */
export function useStopRun(projectId: string, runId: string, chatId: string) {
	const refresh = useRefreshAutomationFeed();
	return useMutation({
		mutationFn: () =>
			Effect.runPromise(client.api.automations.stopRun({ params: { projectId, runId } })),
		onSuccess: () => refresh(chatId),
	});
}

/** Fetches an automation's feed again once the automation changes, since the feed shows its name and how it stands. */
export function useRefreshAutomationFeed() {
	const queries = useQueryClient();
	return (chatId: string) =>
		Promise.all([
			queries.invalidateQueries({ queryKey: chatQuery(chatId).queryKey }),
			queries.invalidateQueries({ queryKey: chatMessagesKey(chatId) }),
		]);
}

/** Renames the chat `chatId`. The lists and the chat show it once it has. */
export function useRenameChat(chatId: string) {
	const refresh = useRefreshChat(chatId);
	return useMutation({
		mutationFn: (name: string) =>
			Effect.runPromise(client.api.chats.renameChat({ params: { chatId }, payload: { name } })),
		onSettled: refresh,
	});
}

/** Fetches again what shows a chat as it is: the chat, and the lists and attention marks it is in. */
function useRefreshChat(chatId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return () =>
		Promise.all([
			queries.invalidateQueries({ queryKey: chatQuery(chatId).queryKey }),
			refreshListsAndAttention(queries, workspaceId),
		]);
}

/**
 * A timestamp for a message being sent that sorts after every message shown:
 * now, or a millisecond after the newest one if this browser's clock is behind
 * the server's.
 */
function timestampAfter(messages: readonly { createdAt: string }[]): string {
	const times = [Date.now(), ...messages.map(({ createdAt }) => Date.parse(createdAt) + 1)];
	return new Date(Math.max(...times)).toISOString();
}

/** When a chat item happened, which puts items in order. */
export function chatItemCreatedAt(item: ChatMessageItem): string {
	return item.kind === "message" ? item.message.createdAt : item.createdAt;
}

export function useOptimisticChatItems(chatId: string | undefined): ChatMessageItem[] {
	const query = useQuery<ChatMessageItem[]>({
		queryKey: optimisticMessagesKey(chatId),
		queryFn: skipToken,
		initialData: [],
	});
	return query.data ?? [];
}
