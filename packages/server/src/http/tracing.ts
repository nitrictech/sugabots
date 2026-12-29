import {
	CONNECTOR_SIGN_IN_CALLBACK_PATH,
	GITHUB_APP_INSTALLED_PATH,
	GITHUB_APP_MADE_PATH,
} from "@sugabots/contracts";
import { API_BASE_PATH } from "@sugabots/contracts/http";
import { Layer } from "effect";
import { FindMyWay, HttpMiddleware, type HttpServerRequest } from "effect/http";
import { HttpApi } from "effect/http-api";
import { ServerApi } from "./api.ts";
import { renamedPaths } from "./renamed-paths.ts";

const previousRoutes = renamedPaths({});

// A token can be in the path itself (a password reset, referral or invitation)
// or in the query (email verification and sign-in callbacks).
const privateLinks = FindMyWay.make<true>();
for (const path of [
	`${API_BASE_PATH}/auth/*`,
	`${API_BASE_PATH}/invitations/*`,
	`${API_BASE_PATH}${CONNECTOR_SIGN_IN_CALLBACK_PATH}`,
	`${API_BASE_PATH}${GITHUB_APP_INSTALLED_PATH}`,
	`${API_BASE_PATH}${GITHUB_APP_MADE_PATH}`,
	"/sign-in",
	"/reset-password",
	"/invite/*",
	"/invitations/*",
	"/join/*",
] as const) {
	privateLinks.all(path, true);
}

/** Also covers a preflight, a wrong method and an old callback address. */
export function carriesPrivateLink(request: HttpServerRequest.HttpServerRequest) {
	// Better Auth can redirect a reset link to any page on a trusted origin.
	const query = request.url.indexOf("?");
	if (query !== -1 && new URLSearchParams(request.url.slice(query)).has("token")) return true;
	const url = previousRoutes.find("GET", request.url)?.handler ?? request.url;
	return privateLinks.find("GET", url) !== undefined;
}

/**
 * Names each request's span by the route it matches, `GET /api/projects/:projectId`,
 * rather than Effect's `http.server GET`. The span is named before routing, so
 * the route is looked up here, from the same API definition the router serves.
 */
export const requestTracing = Layer.merge(
	Layer.succeed(HttpMiddleware.SpanNameGenerator, requestSpanName),
	// Effect records User-Agent even with header capture off. A webhook can use it for its secret.
	Layer.succeed(HttpMiddleware.TracerDisabledWhen, (request) => {
		if (carriesPrivateLink(request)) return true;
		// A sender can include its key even when it gets the HTTP method wrong.
		const path =
			routes.find("POST", request.url)?.handler ??
			previousRoutes.find("POST", request.url)?.handler;
		return path?.startsWith(`${API_BASE_PATH}/webhooks/triggers/`) ?? false;
	}),
);

const routes = FindMyWay.make<string>();
HttpApi.reflect(ServerApi, {
	onGroup: () => {},
	// HttpApi paths always start with "/".
	onEndpoint: ({ endpoint }) =>
		routes.on(endpoint.method, endpoint.path as FindMyWay.PathInput, endpoint.path),
});

function requestSpanName(request: HttpServerRequest.HttpServerRequest): string {
	const path = request.url.split("?", 1)[0] ?? request.url;
	const route = routes.find(request.method, request.url)?.handler;
	if (route) return `${request.method} ${route}`;
	return path.startsWith(API_BASE_PATH) ? request.method : `${request.method} web app`;
}
