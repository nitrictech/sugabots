import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";

/**
 * How the project's computer stands. A bot's computer is its default project's.
 */
export function useProjectComputer(projectId: string, enabled = true) {
	return useQuery({
		queryKey: ["project-computer", projectId],
		enabled,
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.projectComputer.get({ params: { projectId } }), { signal }),
		// Turns and viewers come and go; the panel keeps up without a page reload.
		refetchInterval: 15_000,
	});
}

export function useProjectComputerActions(projectId: string) {
	const queryClient = useQueryClient();
	const settle = {
		onSuccess: (data: unknown) => queryClient.setQueryData(["project-computer", projectId], data),
	};
	return {
		setBotAccess: useMutation({
			mutationFn: (payload: { botId: string; granted: boolean }) =>
				Effect.runPromise(
					client.api.projectComputer.setBotAccess({ params: { projectId }, payload }),
				),
			onSuccess: (data) => {
				settle.onSuccess(data);
				void queryClient.invalidateQueries({ queryKey: ["bots"] });
				void queryClient.invalidateQueries({ queryKey: ["project-bots"] });
			},
		}),
		change: useMutation({
			mutationFn: ({
				action,
				sessions,
			}: {
				action: "reset" | "upgrade";
				sessions?: readonly string[] | undefined;
			}) => {
				const params = { projectId };
				return Effect.runPromise(
					sessions
						? client.api.projectComputer.forceChange({ params, payload: { action, sessions } })
						: client.api.projectComputer[action]({ params }),
				);
			},
			onError: () => queryClient.invalidateQueries({ queryKey: ["project-computer", projectId] }),
			...settle,
		}),
	};
}

/** What the project's computer may connect to beyond what the workspace allows, and changing it. */
export function useProjectComputerNetwork(projectId: string) {
	const queryClient = useQueryClient();
	const queryKey = ["project-computer-network", projectId];
	const store = { onSuccess: (data: unknown) => queryClient.setQueryData(queryKey, data) };
	return {
		network: useQuery({
			queryKey,
			queryFn: ({ signal }) =>
				Effect.runPromise(client.api.projectComputer.network({ params: { projectId } }), {
					signal,
				}),
		}),
		addHost: useMutation({
			mutationFn: (host: string) =>
				Effect.runPromise(
					client.api.projectComputer.addHost({ params: { projectId }, payload: { host } }),
				),
			...store,
		}),
		removeHost: useMutation({
			mutationFn: (host: string) =>
				Effect.runPromise(client.api.projectComputer.removeHost({ params: { projectId, host } })),
			...store,
		}),
	};
}
