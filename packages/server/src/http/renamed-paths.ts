import { Effect } from "effect";
import {
	type FindMyWay,
	HttpRouter,
	HttpServerRequest,
	type HttpServerResponse,
} from "effect/http";

import { renamedPaths, renamedTarget } from "./route-aliases.ts";

/**
 * Serves a request to a renamed path as one to the
 * path that replaced it, with its query kept, before anything reads its path.
 * The old paths are matched as the router matches paths, with its settings:
 * by default ignoring a trailing slash, doubled slashes and case.
 */
export function serveRenamedPaths<E, R>(
	effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
	HttpServerResponse.HttpServerResponse,
	E,
	R | HttpServerRequest.HttpServerRequest
> {
	// Built once for each router configuration requests are served with, not once a request.
	const routers = new WeakMap<Partial<FindMyWay.RouterConfig>, FindMyWay.Router<string>>();
	const routerFor = (config: Partial<FindMyWay.RouterConfig>) => {
		const built = routers.get(config) ?? renamedPaths(config);
		routers.set(config, built);
		return built;
	};
	return Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const url = renamedTarget(
			routerFor(yield* HttpRouter.RouterConfig),
			request.method,
			request.url,
		);
		if (!url) return yield* effect;
		return yield* Effect.provideService(
			effect,
			HttpServerRequest.HttpServerRequest,
			request.modify({ url }),
		);
	});
}
