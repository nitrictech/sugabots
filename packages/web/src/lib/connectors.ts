import type {
	Connector,
	ConnectorAccess,
	ConnectorSignInFailure,
	ConnectorUpdate,
	ConnectorWithTools,
	NewConnector,
	ProjectBotConnector,
	ToolCallPart,
	UnsavedConnector,
} from "@sugabots/contracts";
import { connectorMarkFor, connectorSignInFailures, toolAccessCountsOf } from "@sugabots/contracts";
import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";

/** How many of the connector's tools bots can use: every one not set to off. */
export function usableToolCount(connector: Connector): number {
	return connector.enabled === false ? 0 : connector.toolCounts.allow + connector.toolCounts.ask;
}

/** Whether someone must sign the connector in again, or fix it: it is not signed in, its sign-in expired, or it is failing. */
export function connectorNeedsAttention(connector: Connector): boolean {
	return !connector.signedIn || connector.signInExpired || connector.status === "error";
}

/**
 * A project's connectors, each with how many tools are at each setting. A
 * bot's are its default project's.
 */
export function useConnectors(projectId: string) {
	return useQuery(connectorsQuery(projectId));
}

export function useRestrictableConnectors(projectId: string) {
	return useQuery({
		...connectorListQuery(projectId),
		select: (rows) => rows.filter((row) => "restricted" in row),
	});
}

function connectorsQuery(projectId: string) {
	return queryOptions({
		...connectorListQuery(projectId),
		select: (rows) => rows.filter((row) => "url" in row),
	});
}

function connectorListQuery(projectId: string) {
	return queryOptions({
		queryKey: ["connectors", projectId],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.connectors.list({ params: { projectId } }), { signal }),
	});
}

/**
 * The own connectors of a project's bots, each with whether it is on in the
 * project, where a bot uses one only while it is.
 */
export function useProjectBotConnectors(projectId: string, enabled = true) {
	return useQuery({
		queryKey: projectBotConnectorsKey(projectId),
		enabled,
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.connectors.listProjectBots({ params: { projectId } }), {
				signal,
			}),
	});
}

/**
 * Turns a project bot's own connector on or off in the project, for the
 * address revision shown. When its address changed meanwhile, the server
 * refuses, and the list is read again to show the new address.
 */
export function useSetProjectBotConnectorOn(projectId: string) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: ({
			botId,
			connectorId,
			on,
			addressRevision,
		}: {
			botId: string;
			connectorId: string;
			on: boolean;
			addressRevision: number;
		}) =>
			Effect.runPromise(
				client.api.connectors.setOnInProject({
					params: { projectId, connectorId },
					payload: { botId, on, addressRevision },
				}),
			),
		onSuccess: (changed) =>
			queryClient.setQueryData<ProjectBotConnector[]>(projectBotConnectorsKey(projectId), (rows) =>
				rows?.map((row) => (row.id === changed.id && row.botId === changed.botId ? changed : row)),
			),
		onError: () => queryClient.invalidateQueries({ queryKey: projectBotConnectorsKey(projectId) }),
	});
}

const projectBotConnectorsKey = (projectId: string) => ["projectBotConnectors", projectId];

/** One connector with its tools, without the server's descriptions of them. */
export function useConnectorWithTools(projectId: string, connectorId: string) {
	return useQuery({
		queryKey: connectorKey(projectId, connectorId),
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.connectors.get({ params: { projectId, connectorId } }), {
				signal,
			}),
	});
}

/** Under the project's list, so refreshing the list refreshes every connector read from it too. */
const connectorKey = (projectId: string, connectorId: string) => [
	"connectors",
	projectId,
	connectorId,
];

/** How a connector is named and marked wherever its tools are shown. */
export interface MarkedConnector {
	name: string;
	/** The built-in connector its logo comes from, when it is one. */
	markId?: string;
}

/** Tool labels come only from connectors in this chat's project. */
export function useMarkedConnectors(projectId?: string | null) {
	const { data } = useQuery({ ...connectorsQuery(projectId ?? ""), enabled: Boolean(projectId) });
	return markedConnectorsByHandle(data ?? []);
}

function markedConnectorsByHandle(connectors: readonly Connector[]): Map<string, MarkedConnector> {
	return new Map(
		connectors.map((connector) => [
			connector.handle,
			{ name: connector.name, markId: connectorMarkFor(connector) },
		]),
	);
}

/**
 * The connector recorded on `call`'s approval, as the approver sees it: its
 * name and mark, its address only when `canApprove` and the connector is
 * still as it was when the call was asked, and, while the call waits, whether
 * it has changed since, in which case allowing the call won't run it. Undefined for a call with no
 * recorded connector, or one this member's lists don't include.
 */
export function useApprovalConnector(
	call: ToolCallPart,
	projectId: string | null | undefined,
	canApprove: boolean,
) {
	const binding = call.approval?.connector;
	const enabled = Boolean(projectId && binding);
	const { data: projectConnectors } = useQuery({ ...connectorListQuery(projectId ?? ""), enabled });
	const { data: botConnectors } = useProjectBotConnectors(projectId ?? "", enabled);
	if (!binding) return undefined;

	const connector =
		projectConnectors?.find(({ id }) => id === binding.id) ??
		botConnectors?.find(({ id }) => id === binding.id);
	if (!connector) return undefined;
	if ("restricted" in connector) {
		return { name: connector.name, markId: undefined, url: null, changed: false };
	}
	// Only a waiting call can be stopped by a change; one already decided ran or didn't as it was.
	const changed =
		call.approval?.status === "pending" && connector.configurationRevision !== binding.revision;
	return {
		name: connector.name,
		markId: connectorMarkFor(connector),
		url: canApprove && !changed ? connector.url : null,
		changed,
	};
}

export function useConnectorActions(projectId: string) {
	const queryClient = useQueryClient();
	const listKey = ["connectors", projectId];
	const updateKey = ["connectors", projectId, "update"];
	const refresh = () => queryClient.invalidateQueries({ queryKey: listKey });
	const { connectors } = client.api;

	return {
		create: useMutation({
			mutationFn: (json: NewConnector) =>
				Effect.runPromise(
					connectors.create({ params: { projectId }, payload: { connector: json } }),
				),
			onSuccess: refresh,
		}),
		/**
		 * A change to what bots may do with the tools shows at once. Changes are
		 * sent one at a time, in the order made, so the last one made is the one
		 * kept. The list is fetched again once the last of several quick changes
		 * is done, so an earlier one's answer does not show the later ones
		 * undone; that also takes back any that failed. While none are left, a
		 * failed one is put back at once.
		 */
		update: useMutation({
			mutationKey: updateKey,
			scope: { id: `connector-update:${projectId}` },
			mutationFn: ({ connectorId, json }: { connectorId: string; json: ConnectorUpdate }) =>
				Effect.runPromise(
					connectors.update({ params: { projectId, connectorId }, payload: { changes: json } }),
				),
			onMutate: async ({ connectorId, json }) => {
				const chosen = choiceFor(json);
				if (!chosen) return undefined;
				await queryClient.cancelQueries({ queryKey: listKey });
				const detailKey = connectorKey(projectId, connectorId);
				const before = {
					list: queryClient.getQueryData<Connector[]>(listKey),
					detail: queryClient.getQueryData<ConnectorWithTools>(detailKey),
				};
				const detail = before.detail && {
					...before.detail,
					tools: before.detail.tools.map((tool) => ({
						...tool,
						access: chosen(tool.name) ?? tool.access,
					})),
				};
				if (detail) queryClient.setQueryData(detailKey, detail);
				queryClient.setQueryData<Connector[]>(listKey, (listed) =>
					listed?.map((one) => {
						if (one.id !== connectorId) return one;
						if (detail) return { ...one, toolCounts: toolAccessCountsOf(detail.tools) };
						return json.access ? { ...one, toolCounts: allAt(one, json.access) } : one;
					}),
				);
				return { before, detailKey };
			},
			onError: (_failure, _change, context) => {
				// Changes still on their way are shown over it; the refetch after the last sorts it out.
				if (!context || queryClient.isMutating({ mutationKey: updateKey }) > 1) return;
				queryClient.setQueryData(listKey, context.before.list);
				queryClient.setQueryData(context.detailKey, context.before.detail);
			},
			onSettled: () => {
				// This mutation still counts until its own onSettled is done.
				if (queryClient.isMutating({ mutationKey: updateKey }) > 1) return;
				return refresh();
			},
		}),
		remove: useMutation({
			mutationFn: ({ connectorId }: { connectorId: string }) =>
				Effect.runPromise(connectors.remove({ params: { projectId, connectorId } })),
			onSuccess: refresh,
		}),
		testUnsaved: useMutation({
			mutationFn: (json: UnsavedConnector) =>
				Effect.runPromise(connectors.testUnsaved({ params: { projectId }, payload: json })),
		}),
		test: useMutation({
			mutationFn: ({ connectorId }: { connectorId: string }) =>
				Effect.runPromise(connectors.test({ params: { projectId, connectorId } })),
			onSettled: refresh,
		}),
		/**
		 * A built-in connector: makes the connector and leaves for its sign-in, as one
		 * step. Its tools are learnt once the sign-in finishes, each starting at
		 * its default.
		 */
		connect: useMutation({
			mutationFn: async (json: { name: string; url: string }) => {
				const result = await Effect.runPromise(
					connectors.connectBuiltIn({ params: { projectId }, payload: json }),
				);
				browser.go(result.authorizationUrl);
				return result;
			},
		}),
		/**
		 * Starts signing a connector in. The browser leaves for the authorization
		 * server and comes back to this page through the API's callback, so
		 * nothing here needs to wait for it.
		 */
		signIn: useMutation({
			mutationFn: async ({ connectorId }: { connectorId: string }) => {
				const result = await Effect.runPromise(
					connectors.startOAuth({ params: { projectId, connectorId } }),
				);
				// Left here rather than in `onSuccess`, which is skipped once the
				// card that asked has gone from the page.
				if (result.authorizationUrl) browser.go(result.authorizationUrl);
				return result;
			},
			onSuccess: (result) => {
				if (!result.authorizationUrl) void refresh();
			},
		}),
	};
}

/**
 * What `change` sets each tool to, by its name, as the server will once it has
 * it, or nothing when it leaves the tools alone.
 */
function choiceFor(
	change: ConnectorUpdate,
): ((toolName: string) => ConnectorAccess | undefined) | undefined {
	const { access, toolAccess } = change;
	if (access) return () => access;
	if (toolAccess) return (toolName) => toolAccess[toolName];
	return undefined;
}

/** The connector's counts with every one of its tools at `access`. */
function allAt(connector: Connector, access: ConnectorAccess): Connector["toolCounts"] {
	const { allow, ask, off } = connector.toolCounts;
	return { allow: 0, ask: 0, off: 0, [access]: allow + ask + off };
}

/**
 * bearerAuthorization returns `token` as an `Authorization` header value:
 * `Bearer <token>`, trimmed, with no doubled `Bearer ` when `token` already has one.
 */
export function bearerAuthorization(token: string): string {
	return `Bearer ${token.trim().replace(/^bearer\s+/i, "")}`;
}

/** Leaving the page, behind one seam so a test can watch it. */
export const browser = { go: (url: string) => window.location.assign(url) };

/**
 * Why a connector's sign-in did not finish, in words for the member, from
 * the code the API put in the address. Anybody can write an address, so a
 * code the API does not send gets the general sentence instead of being shown.
 */
export function signInFailureReason(code: string): string {
	return isSignInFailure(code) ? SIGN_IN_FAILURE_REASONS[code] : "Something went wrong. Try again.";
}

const SIGN_IN_FAILURE_REASONS: Record<ConnectorSignInFailure, string> = {
	unknown_state: "The sign-in couldn't be found. Try again.",
	refused: "The server's sign-in was refused or canceled.",
	not_completed: "The server didn't accept the sign-in. Try again.",
};

function isSignInFailure(code: string): code is ConnectorSignInFailure {
	return (connectorSignInFailures as readonly string[]).includes(code);
}
