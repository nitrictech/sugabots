export * as Web from "./web.ts";

import type { OutputOf } from "@sugabots/contracts/operations";
import type { WEB_FETCH_TOOL, WEB_SEARCH_TOOL } from "@sugabots/contracts/operations/web";
import { Context, Effect, Layer } from "effect";
import { serviceOperations } from "../../database/database.ts";
import type { Approved } from "../../proofs/approved.ts";
import type { CanUseWeb } from "../../proofs/can-use-web.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { Egress } from "../network/egress.ts";
import { providerSearch, searchEndpoint } from "../search-providers/provider-search.ts";
import { pageFetcher, WEB_FETCH_LIMITS } from "./fetch-page.ts";

export interface Interface {
	readonly fetch: <P, W, X>(
		canFetch: CanUseWeb<P, W, typeof WEB_FETCH_TOOL>,
		approved: Approved<P, X, [W], "web.fetch">,
	) => Effect.Effect<OutputOf<"web.fetch">>;
	readonly search: <P, W, X>(
		canSearch: CanUseWeb<P, W, typeof WEB_SEARCH_TOOL>,
		approved: Approved<P, X, [W], "web.search">,
	) => Effect.Effect<OutputOf<"web.search">>;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Web") {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	const operation = yield* serviceOperations<Interface>("Web");
	const egress = yield* Egress.Service;
	const fetchPage = pageFetcher({ fetch: egress.webFetch, ...WEB_FETCH_LIMITS });
	return Service.of({
		fetch: (_canFetch, { input: { url } }) =>
			operation(
				"fetch",
				// biome-ignore lint/plugin: fetchPage returns network and page errors as outcomes.
				Effect.promise((signal) => fetchPage(url, signal)),
			),

		search: ({ provider }, { input }) => {
			const search = providerSearch(
				provider,
				egress.providers.for({ baseUrl: searchEndpoint(provider) }),
			);
			return operation("search", search(input));
		},
	});
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));

export const layer = layerNoDeps;
