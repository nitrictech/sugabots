import { API_BASE_PATH } from "@sugabots/contracts/http";
import { Layer } from "effect";
import { FindMyWay, HttpMiddleware, type HttpServerRequest } from "effect/http";
import { HttpApi } from "effect/http-api";
import { ServerApi } from "./api.ts";
import { renamedPaths } from "./renamed-paths.ts";

const previousRoutes = renamedPaths({});

/**
 * Names each request's span by the route it matches, `GET /api/projects/:projectId`,
 * rather than Effect's `http.server GET`. The span is named before routing, so
 * the route is looked up here, from the same API definition the router serves.
 */
export const requestTracing = Layer.merge(
	Layer.succeed(HttpMiddleware.SpanNameGenerator, requestSpanName),
	// Effect records User-Agent even with header capture off. A webhook can use it for its secret.
	Layer.succeed(HttpMiddleware.TracerDisabledWhen, (request) => {
		// A sender can include its key even when it gets the HTTP method wrong.
		const path =
			routes.find("POST", request.url)?.handler ??
			previousRoutes.find("POST", request.url)?.handler;
		return path?.startsWith(`${API_BASE_PATH}/webhooks/triggers/`) ?? false;
	}),
);

const AUTH_PATH = `${API_BASE_PATH}/auth/`;

const routes = FindMyWay.make<string>();
HttpApi.reflect(ServerApi, {
	onGroup: () => {},
	// HttpApi paths always start with "/".
	onEndpoint: ({ endpoint }) =>
		routes.on(endpoint.method, endpoint.path as FindMyWay.PathInput, endpoint.path),
});

function requestSpanName(request: HttpServerRequest.HttpServerRequest): string {
	const path = request.url.split("?", 1)[0] ?? request.url;
	// better-auth's paths are fixed, `/api/auth/sign-in/email`, so they name themselves.
	if (path.startsWith(AUTH_PATH)) return `${request.method} ${path}`;
	const route = routes.find(request.method, request.url)?.handler;
	if (route) return `${request.method} ${route}`;
	return path.startsWith(API_BASE_PATH) ? request.method : `${request.method} web app`;
}
