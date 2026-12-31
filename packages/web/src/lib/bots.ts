import type { Bot, BotUpdate, NewBot } from "@sugabots/contracts";
import {
	type QueryClient,
	queryOptions,
	skipToken,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";
import { projectChatsKey } from "@/lib/chats.ts";
import { projectsQuery, useProjectBots } from "@/lib/projects.ts";
import { useRequiredWorkspaceId, useWorkspace, workspaceAccessKey } from "@/lib/workspace.ts";

export const DELETED_BOT_WORK_KEPT =
	"Your chats, files and settings are still here and private to you.";

export function deletedBotNotice(name: string): string {
	return `${name} has been deleted. ${DELETED_BOT_WORK_KEPT}`;
}

/**
 * The bots in the workspace being looked at.
 *
 * One query for the whole roster, which the sidebar lists and every bot route
 * resolves its handle out of.
 *
 * The API lists only the bots the member reaches, including retained history.
 */
export function useBots(): {
	bots: readonly Bot[] | undefined;
	isPending: boolean;
	error: unknown;
	refetch: () => Promise<{ data?: readonly Bot[] }>;
} {
	const workspace = useWorkspace();
	const query = useQuery(botsQuery(workspace.workspace?.id));

	return {
		bots: query.data,
		isPending: workspace.isPending || query.isPending,
		error: query.error,
		refetch: query.refetch,
	};
}

/** The bots of one workspace, which need not be the one being looked at. */
export function botsQuery(workspaceId: string | undefined) {
	return queryOptions({
		queryKey: ["bots", workspaceId],
		queryFn: workspaceId
			? ({ signal }) =>
					Effect.runPromise(client.api.bots.list({ params: { workspace: workspaceId } }), {
						signal,
					})
			: skipToken,
	});
}

/** Opening a bot is the first use. A roster, mention or project bot list is not. */
export async function openPersonalProject(queries: QueryClient, bot: Bot, signal?: AbortSignal) {
	if (bot.defaultProjectId) return bot.defaultProjectId;
	const { projectId } = await Effect.runPromise(
		client.api.bots.open({ params: { botId: bot.id } }),
		{ signal },
	);
	queries.setQueryData(botsQuery(bot.workspaceId).queryKey, (bots) =>
		bots?.map((one) => (one.id === bot.id ? { ...one, defaultProjectId: projectId } : one)),
	);
	return projectId;
}

/** Wait for the personal project before rendering pages that read or change its contents. */
export function useOpenBot(bot: Bot | undefined) {
	const queries = useQueryClient();
	const opening = useQuery({
		queryKey: ["personalProject", bot?.id],
		staleTime: 0,
		queryFn:
			bot?.permissions.talk && !bot.defaultProjectId
				? ({ signal }) => openPersonalProject(queries, bot, signal)
				: skipToken,
	});
	return {
		pending: bot?.permissions.talk && !bot.defaultProjectId,
		error: opening.error,
		retrying: opening.isRefetching,
		retry: () => void opening.refetch(),
	};
}

export function isOwnAssistant(bot: Bot): boolean {
	return bot.assistant && bot.permissions.talk;
}

/**
 * The bot at `address`: the one the API gives that address for the member
 * looking (`Bot.address`), or any bot by `~` and its id, as links core writes
 * name a personal bot.
 */
export function findBot(bots: readonly Bot[] | undefined, address: string): Bot | undefined {
	return (
		bots?.find((one) => one.address === address) ?? bots?.find((one) => `~${one.id}` === address)
	);
}

/** The bot at `address`, once the roster has loaded. */
export function useBotAtAddress(address: string): {
	bot: Bot | undefined;
	error: unknown;
} {
	const { bots, error } = useBots();
	return { bot: findBot(bots, address), error };
}

/** A restricted bot may only be listed inside this project. */
export function useBot(botId: string | null | undefined, projectId?: string): Bot | undefined {
	const { bots } = useBots();
	const matches = (bot: Bot) => bot.id === botId;
	const direct = botId ? bots?.find(matches) : undefined;
	const listed = useProjectBots(botId && bots && !direct ? projectId : undefined);
	return direct ?? listed.data?.find(matches);
}

/** The member's own Personal Assistants among `bots`, oldest first. */
export function ownAssistants(bots: readonly Bot[] | undefined): readonly Bot[] {
	return (bots ?? [])
		.filter(isOwnAssistant)
		.toSorted(
			(one, other) =>
				(one.createdAt ?? "").localeCompare(other.createdAt ?? "") ||
				one.id.localeCompare(other.id),
		);
}

/** Pins a bot to the member's sidebar, or unpins it. */
export function usePinBot() {
	const invalidate = useInvalidateBots();
	return useMutation({
		mutationFn: ({ botId, pinned }: { botId: string; pinned: boolean }) =>
			Effect.runPromise(
				pinned
					? client.api.bots.pin({ params: { botId } })
					: client.api.bots.unpin({ params: { botId } }),
			),
		onSuccess: invalidate,
	});
}

export function useModels({
	enabled = true,
	refetchInterval = false,
}: {
	enabled?: boolean;
	refetchInterval?: number | false;
} = {}) {
	const workspaceId = useWorkspace().workspace?.id;
	return useQuery({
		queryKey: ["models", workspaceId],
		refetchInterval,
		queryFn:
			workspaceId && enabled
				? ({ signal }) =>
						Effect.runPromise(
							client.api.modelProviders.listEnabledModels({ params: { workspace: workspaceId } }),
							{ signal },
						)
				: skipToken,
	});
}

export function useCreateBot() {
	const invalidate = useInvalidateBots();
	const workspaceId = useRequiredWorkspaceId();

	return useMutation({
		mutationFn: (input: NewBot) =>
			Effect.runPromise(
				client.api.bots.create({ params: { workspace: workspaceId() }, payload: input }),
			),
		onSuccess: invalidate,
	});
}

/** What every change to a bot in the workspace `workspaceId` is saved under. */
const botUpdateKey = (workspaceId: string | undefined) => ["bot-update", workspaceId];

/**
 * Saves a change to one bot. The roster is patched before the API answers,
 * so a switch moves under the pointer rather than after a round trip. Changes
 * to one bot are sent one at a time, in the order made, so the last one made
 * is the one kept. The roster is refetched once every bot's changes are
 * settled, which also takes back any that failed; while none are left, a
 * failed one is put back at once.
 */
export function useUpdateBot(botId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	const invalidate = useInvalidateBots();
	const rosterKey = ["bots", workspaceId];
	const mutationKey = botUpdateKey(workspaceId);
	// Counts this change itself until its own callbacks are done.
	const othersPending = () => queries.isMutating({ mutationKey }) > 1;

	return useMutation({
		mutationKey,
		scope: { id: `bot-update:${botId}` },
		mutationFn: (input: BotUpdate) =>
			Effect.runPromise(client.api.bots.update({ params: { botId }, payload: { changes: input } })),
		onMutate: async (input) => {
			await queries.cancelQueries({ queryKey: rosterKey });
			const before = queries.getQueryData<Bot[]>(rosterKey)?.find((bot) => bot.id === botId);
			queries.setQueryData<Bot[]>(rosterKey, (roster) =>
				roster?.map((bot) => (bot.id === botId ? { ...bot, ...input } : bot)),
			);
			return { before };
		},
		onError: (_error, _input, context) => {
			const before = context?.before;
			// Changes still on their way are shown over it; the refetch after the last sorts it out.
			if (!before || othersPending()) return;
			queries.setQueryData<Bot[]>(rosterKey, (roster) =>
				roster?.map((bot) => (bot.id === botId ? before : bot)),
			);
		},
		// Not awaited: the save's outcome should not wait on the roster refetch.
		onSettled: () => {
			if (othersPending()) return;
			void invalidate();
		},
	});
}

/**
 * Fetches again what shows the workspace's bots once one changed, unless
 * changes made here to a bot are still on their way: those are shown over
 * what the server has, and the refetch once they settle shows this change too.
 * The list of projects is left as it is: the bot counts it shows change only
 * with a change of reach.
 */
export async function refreshAfterBotChange(
	queries: QueryClient,
	workspaceId: string | undefined,
): Promise<void> {
	if (queries.isMutating({ mutationKey: botUpdateKey(workspaceId) }) > 0) return;
	await Promise.all([
		invalidateBotLists(queries, workspaceId),
		// The bot may have moved to a model turned on since the models were read.
		queries.invalidateQueries({ queryKey: ["models", workspaceId] }),
	]);
}

/** Fetches the bots again, leaving a change made here to one until it settles, as `refreshAfterBotChange` does. */
export function refreshBots(queries: QueryClient, workspaceId: string | undefined): void {
	if (queries.isMutating({ mutationKey: botUpdateKey(workspaceId) }) > 0) return;
	// Several places can ask at once, and share one request.
	const shared = { cancelRefetch: false };
	void queries.invalidateQueries({ queryKey: ["bots", workspaceId] }, shared);
	void queries.invalidateQueries({ queryKey: ["project-bots"] }, shared);
}

function invalidateBotLists(queries: QueryClient, workspaceId: string | undefined) {
	return Promise.all([
		queries.invalidateQueries({ queryKey: ["bots", workspaceId] }),
		queries.invalidateQueries({ queryKey: ["bot-managers"] }),
		queries.invalidateQueries({ queryKey: workspaceAccessKey(workspaceId) }),
		// A changed handle affects past mentions and the next message's recipients.
		queries.invalidateQueries({ queryKey: ["chat"] }),
		queries.invalidateQueries({ queryKey: projectChatsKey(workspaceId) }),
		queries.invalidateQueries({ queryKey: ["project-bots"] }),
		// A new model or instructions turn the member's Allow choices back to Ask.
		queries.invalidateQueries({ queryKey: ["project-access"] }),
	]);
}

export function useDeleteBot() {
	const invalidate = useInvalidateBots();

	return useMutation({
		mutationFn: (botId: string) => Effect.runPromise(client.api.bots.remove({ params: { botId } })),
		onSuccess: invalidate,
	});
}

function useInvalidateBots(): () => Promise<void> {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;

	return async () => {
		await Promise.all([
			invalidateBotLists(queries, workspaceId),
			// Deleting a bot changes the bot count shown for its projects.
			queries.invalidateQueries({ queryKey: projectsQuery(workspaceId).queryKey }),
		]);
	};
}

export function useBotManagers(botId: string) {
	return useQuery({
		queryKey: ["bot-managers", botId],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.bots.listManagers({ params: { botId } }), { signal }),
	});
}

export function useChangeBotManager(botId: string) {
	const invalidate = useInvalidateBots();

	return useMutation({
		mutationFn: ({ memberId, add }: { memberId: string; add: boolean }) =>
			Effect.runPromise(
				add
					? client.api.bots.addManager({ params: { botId }, payload: { memberId } })
					: client.api.bots.removeManager({ params: { botId, memberId } }),
			),
		onSuccess: invalidate,
	});
}

/** A separate roster for Workspace Settings. Discard it when the page closes. */
export function useBotsForRestriction(workspaceId: string) {
	return useQuery({
		queryKey: ["bots", workspaceId, "restrictions"],
		queryFn: ({ signal }) =>
			Effect.runPromise(
				client.api.bots.listForRestriction({ params: { workspace: workspaceId } }),
				{ signal },
			),
		gcTime: 0,
	});
}
