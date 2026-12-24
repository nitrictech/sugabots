import {
	type CompleteWorkspaceSetup,
	type ModelProvider,
	type ProviderModel,
	providerLacksCredential,
} from "@sugabots/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";
import { botsQuery } from "@/lib/bots.ts";
import { useProviderActions } from "@/lib/model-providers.ts";
import { workspacesQuery } from "@/lib/workspace.ts";

/** Finishing setup makes the first bot's model the workspace's default and every system bot's. */
export function useCompleteWorkspaceSetup() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (payload: CompleteWorkspaceSetup) =>
			Effect.runPromise(client.api.workspaceSetup.complete({ payload })),
		onSuccess: (_, { workspaceId }) =>
			Promise.all([
				// The workspace is now set up, which the shell asks before it opens it.
				queries.invalidateQueries({ queryKey: workspacesQuery.queryKey }),
				queries.invalidateQueries({ queryKey: ["models", workspaceId] }),
				queries.invalidateQueries({ queryKey: botsQuery(workspaceId).queryKey }),
			]),
	});
}

/**
 * Listing the models of the provider workspace setup just added, so the member can
 * choose one. Adding a server you run, which needs no key, lists none by
 * itself. Settles once the workspace's providers include the outcome.
 */
export function useListFirstProviderModels() {
	const { discoverModels } = useProviderActions();
	return useMutation({
		mutationFn: async (provider: ModelProvider) => {
			// Signing in to a subscription lists its models, so there is nothing to ask before then.
			if (providerLacksCredential(provider)) return;
			await discoverModels.mutateAsync({ providerId: provider.id });
		},
	});
}

/**
 * The second half of workspace setup's model step: switching `model` on for the
 * workspace. The first model switched on becomes the default, which the
 * member's Personal Assistants with no model then run on.
 */
export function useChooseFirstModel() {
	const actions = useProviderActions();
	return useMutation({
		mutationFn: async ({ provider, model }: { provider: ModelProvider; model: ProviderModel }) => {
			const providerId = provider.id;
			if (!model.enabled) {
				await actions.setModel.mutateAsync({ providerId, modelId: model.id, enabled: true });
			}
			// A provider that didn't answer when it was added stays off, even once a retry lists its
			// models. It goes on after the model, so the model chosen is the one that becomes the default.
			if (!provider.active) {
				await actions.update.mutateAsync({ providerId, json: { active: true } });
			}
		},
	});
}
