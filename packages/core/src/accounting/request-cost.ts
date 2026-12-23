import {
	estimateCost,
	openRouterReportedCost,
	type RequestUsage,
	ratesFromModelsDev,
	Usd,
	usageFromAiSdk,
} from "@sugabots/accounting";
import { providerBuiltIn } from "@sugabots/contracts";
import type { LanguageModelUsage } from "ai";
import {
	dialectFor,
	type ModelRegistry,
	type ProviderIdentity,
} from "../providers/model-providers/dialects/index.ts";
import type { ModelRequests } from "./model-requests.ts";

const FREE = Usd.make(0);

/** xAI counts reasoning tokens outside its completion tokens, unlike OpenAI. */
function withReasoningInOutput(usage: RequestUsage): RequestUsage {
	if (usage.outputTokens === undefined || usage.reasoningTokens === undefined) return usage;
	return { ...usage, outputTokens: usage.outputTokens + usage.reasoningTokens };
}

/**
 * What one completed request cost, or `undefined` when that can't be said.
 *
 * A server the workspace runs itself costs nothing, and neither does a
 * request a subscription sign-in made, which its flat plan covers; one the
 * same provider made with a key is paid for. Otherwise the provider's own
 * figure is believed where it gives one, and the request is priced from the
 * registry where it doesn't.
 */
export function requestCost(
	provider: ProviderIdentity & { readonly signedIn: boolean },
	model: string,
	usage: LanguageModelUsage,
	registry: Pick<ModelRegistry, "cost" | "version">,
): ModelRequests.Cost | undefined {
	const builtIn = provider.builtIn ? providerBuiltIn(provider.builtIn) : undefined;
	if (builtIn?.hosting === "local") return { usd: FREE, source: "local" };
	if (provider.signedIn) return { usd: FREE, source: "subscription" };

	const reported = builtIn?.id === "openrouter" ? openRouterReportedCost(usage) : undefined;
	if (reported !== undefined) return { usd: reported, source: "provider-reported" };

	const requestedModelId = dialectFor(provider).requestModelId?.(model) ?? model;
	const published = registry.cost(requestedModelId, provider);
	if (!published) return undefined;
	const counts = usageFromAiSdk(usage);
	const priced =
		builtIn?.id === "xai" || builtIn?.id === "supergrok" ? withReasoningInOutput(counts) : counts;
	const estimate = estimateCost(priced, ratesFromModelsDev(published));
	return estimate._tag === "Priced" ? { usd: estimate.usd, source: registry.version } : undefined;
}
