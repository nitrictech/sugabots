import type { Modality, ModelCost } from "@opencode-ai/models";
import type { BuiltInProviderId, ProviderModelCapability } from "@sugabots/contracts";
import { capabilitiesFrom, type DiscoveredModel, type ProviderIdentity } from "./dialect.ts";
import { generatedAt, loadProviders } from "./model-snapshot.ts";

/**
 * What is known about a model whose provider does not say.
 *
 * OpenAI's listing names its models and nothing more, and Anthropic's adds
 * only a display name, so a workspace connecting either would see every model
 * as capable of nothing. The registry answers from models.dev, the database
 * OpenCode reads, through the snapshot its package ships: the API never calls
 * out for it, and a dependency bump is what brings in new models. A provider
 * that does report something about a model is always believed over it.
 */

/** The part of models.dev the registry reads; the package's `ProviderMap` is one. */
export type RegistrySource = Record<
	string,
	{
		api?: string;
		models: Record<
			string,
			{
				name?: string;
				tool_call?: boolean;
				reasoning?: boolean;
				modalities?: { input?: readonly Modality[]; output?: readonly Modality[] };
				limit?: { context?: number };
				cost?: ModelCost;
			}
		>;
	}
>;

type RegistryModel = RegistrySource[string]["models"][string];

export interface ModelRegistry {
	/** The model with what the provider left blank filled in from the registry. */
	complete(model: DiscoveredModel, provider: ProviderIdentity): DiscoveredModel;
	/**
	 * What the provider publishes it charges for the model, from its own entry.
	 * Undefined when the provider has none: another provider's price for a
	 * model of the same name is no estimate of this one's.
	 */
	cost(modelId: string, provider: ProviderIdentity): ModelCost | undefined;
	/** Which snapshot of the registry answered, recorded beside each estimate it priced. */
	readonly version: string;
}

/**
 * models.dev's id for each built-in provider that it lists, where the two differ or the
 * registry gives no address to match on. Anything else is matched by host.
 */
const MODELS_DEV_PROVIDER: Partial<Record<BuiltInProviderId, string>> = {
	anthropic: "anthropic",
	openai: "openai",
	chatgpt: "openai",
	openrouter: "openrouter",
	gemini: "google",
	groq: "groq",
	xai: "xai",
	supergrok: "xai",
	mistral: "mistral",
	deepseek: "deepseek",
	together: "togetherai",
	fireworks: "fireworks-ai",
	cerebras: "cerebras",
	lmstudio: "lmstudio",
};

/**
 * Whose entry to believe when many providers list the same bare model id.
 * The vendor first, then the gateways that curate; anything else alphabetically.
 */
const PREFERRED_PROVIDERS = ["openai", "anthropic", "google", "openrouter"];

const preference = (providerId: string) => {
	const index = PREFERRED_PROVIDERS.indexOf(providerId);
	return index === -1 ? PREFERRED_PROVIDERS.length : index;
};

/** The last path segment: a gateway lists a vendor's model as `openai/gpt-4o`. */
const bare = (modelId: string) => modelId.slice(modelId.lastIndexOf("/") + 1);

export function registryFrom(source: RegistrySource, version: string): ModelRegistry {
	const providerByHost = new Map<string, string>();
	const byBareId = new Map<string, { providerId: string; model: RegistryModel }>();
	for (const [providerId, provider] of Object.entries(source)) {
		const host = provider.api ? URL.parse(provider.api)?.hostname : undefined;
		if (host && !providerByHost.has(host)) providerByHost.set(host, providerId);
		for (const [modelId, model] of Object.entries(provider.models)) {
			const id = bare(modelId);
			const current = byBareId.get(id);
			if (
				!current ||
				preference(providerId) < preference(current.providerId) ||
				(preference(providerId) === preference(current.providerId) &&
					providerId < current.providerId)
			) {
				byBareId.set(id, { providerId, model });
			}
		}
	}

	const ownEntry = (modelId: string, provider: ProviderIdentity): RegistryModel | undefined => {
		const providerId =
			(provider.builtIn && MODELS_DEV_PROVIDER[provider.builtIn]) ??
			providerByHost.get(new URL(provider.baseUrl).hostname);
		return providerId ? source[providerId]?.models[modelId] : undefined;
	};
	const lookup = (modelId: string, provider: ProviderIdentity): RegistryModel | undefined =>
		ownEntry(modelId, provider) ?? byBareId.get(bare(modelId))?.model;

	return {
		version,
		cost: (modelId, provider) => ownEntry(modelId, provider)?.cost,
		complete(model, provider) {
			const known = lookup(model.modelId, provider);
			if (!known) return model;
			const context = known.limit?.context ?? 0;
			return {
				modelId: model.modelId,
				displayName: model.displayName ?? known.name ?? null,
				capabilities:
					model.capabilities.length > 0 ? model.capabilities : capabilitiesOf(model.modelId, known),
				contextLength: model.contextLength ?? (context > 0 ? context : null),
			};
		},
	};
}

/**
 * The registry has no word for an embedding model, but every one it lists is
 * named for it, and the picker relies on the capability to leave them out.
 */
function capabilitiesOf(modelId: string, known: RegistryModel): ProviderModelCapability[] {
	const capabilities = capabilitiesFrom({
		tools: known.tool_call === true,
		thinking: known.reasoning === true,
		inputs: known.modalities?.input ?? [],
		outputs: known.modalities?.output ?? [],
	});
	if (/embed/.test(bare(modelId))) capabilities.push("embeddings");
	return capabilities;
}

/** Index the read-only catalog once, when the first model needs it. */
function snapshotRegistry(): ModelRegistry {
	const version = `models.dev@${generatedAt}`;
	let registry: ModelRegistry | undefined;
	const current = () => (registry ??= registryFrom(loadProviders(), version));
	return {
		version,
		cost: (id, provider) => current().cost(id, provider),
		complete: (model, provider) => current().complete(model, provider),
	};
}

export const modelsDev = snapshotRegistry();
