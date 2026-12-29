import { API_BASE_PATH, InternalServerError, NotFound } from "@sugabots/contracts/http";
import type { SessionAuthentication } from "@sugabots/core/authentication/session";
import type { WebhookAuthentication } from "@sugabots/core/authentication/webhook";
import type { Database } from "@sugabots/core/database/database";
import { withoutParameters } from "@sugabots/core/database/errors";
import type { EventBus } from "@sugabots/core/database/events/bus";
import { Ids } from "@sugabots/core/ids/ids";
import type { Egress } from "@sugabots/core/providers/network/egress";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { processLayer } from "@sugabots/core/tiers";
import { UserText, userText } from "@sugabots/errors";
import { Clock, Effect, Layer, type Types } from "effect";
import {
	HttpMethod,
	HttpMiddleware,
	HttpRouter,
	type HttpServer,
	HttpServerError,
	HttpServerRequest,
	HttpServerResponse,
} from "effect/http";
import { HttpApiBuilder } from "effect/http-api";
import { Authentication } from "../auth/authentication.ts";
import { requireCookieOrigin, sessionLayer } from "../auth/middleware.ts";
import { chatFileRoutes } from "../routes/chat-files/routes.ts";
import { eventStreamRoutes } from "../routes/event-streams/routes.ts";
import { liveFileRoutes } from "../routes/live-files/routes.ts";
import { sessionRoutes } from "../routes/session/routes.ts";
import { signInCallbackRoutes } from "../routes/sign-in-callbacks/routes.ts";
import { webhookRoutes } from "../routes/webhooks/routes.ts";
import { ServerApi } from "./api.ts";
import { contentPageRoutes, onlyPagesOnContentHost } from "./content-pages.ts";
import { desktopViewerRoutes } from "./desktop-viewer.ts";
import { failureResponse } from "./errors.ts";
import { liveDocumentRoutes } from "./live-documents.ts";
import { operationRoutes } from "./operation-routes.ts";
import { serveRenamedPaths } from "./renamed-paths.ts";
import type { HttpServices } from "./services.ts";
import { carriesPrivateLink } from "./tracing.ts";
import { limitJsonBody, validateRequestLayer } from "./validation.ts";

/** Sign-up, sign-in, email verification and password resets. */
const betterAuthRoutes = Layer.effectDiscard(
	Effect.gen(function* () {
		const router = yield* HttpRouter.HttpRouter;
		const authentication = yield* Authentication.Service;
		// The request as `limitJsonBody` read it, not as the route was given it.
		yield* router.add("*", `${API_BASE_PATH}/auth/*`, () =>
			limitJsonBody(
				HttpServerRequest.HttpServerRequest.pipe(
					Effect.flatMap(toWebRequest),
					Effect.flatMap(authentication.handler),
					Effect.map(HttpServerResponse.fromWeb),
				),
			),
		);
	}),
).pipe(processLayer);

/**
 * The API, as routes on an `HttpRouter`.
 *
 * What the endpoints are is `Api` in `@sugabots/contracts/http`, which
 * `packages/sdk` derives its client from; this is where each group gets its
 * handlers and each middleware its implementation. Every operation offered
 * over HTTP has the one handler `operationRoutes` gives; the groups written
 * by hand have their own. A hand-written group left out, or a handler missing
 * from one, does not compile. better-auth's wildcard is beside
 * the API rather than in it, because the client reaches it through
 * better-auth's own SDK.
 *
 * The routes take their services from the layer's context: the operations and
 * views in `HttpServices`, and the database, server settings, sessions and event
 * bus in `ApiInfrastructure`. The `Session` middleware authenticates the
 * request; each operation authorizes the principal it built, so no middleware
 * decides access.
 * `createTestApp` in `app.test-support.ts` drives the same routes with fakes.
 */
export const apiLayer: Layer.Layer<never, never, HttpServices | ApiInfrastructure> = Layer.mergeAll(
	HttpApiBuilder.layer(ServerApi).pipe(
		Layer.provide(
			Layer.mergeAll(
				operationRoutes,
				sessionRoutes,
				chatFileRoutes,
				liveFileRoutes,
				signInCallbackRoutes,
				eventStreamRoutes,
				webhookRoutes,
			).pipe(Layer.provide(Layer.merge(sessionLayer, validateRequestLayer))),
		),
	),
	betterAuthRoutes,
	desktopViewerRoutes,
	liveDocumentRoutes,
	contentPageRoutes,
).pipe(
	// Each handler's Effect runs against the process's database, which the
	// router hands to it per request rather than capturing it once.
	HttpRouter.provideRequest(processLayer(Layer.effectContext(Effect.context<Database>()))),
	Layer.provide(
		// TypeScript 7.1 infers the middleware's error and requirements as `unknown`.
		HttpRouter.middleware<
			Types.unhandled,
			HttpServerRequest.HttpServerRequest,
			never,
			ServerSettings.Service | Ids.Service,
			true
		>(
			Effect.gen(function* () {
				const { trustedOrigins, contentOrigin } = yield* ServerSettings.Service;
				return everyRequest(trustedOrigins, contentOrigin, yield* Ids.Service);
			}),
			{ global: true },
		),
	),
);

/**
 * What the API is built on besides the core services: the database each
 * request runs against, the server's addresses, who holds a session and the
 * authenticator that makes its principal, the authenticator that admits a
 * webhook call by the secret of the trigger or GitHub app it is addressed to,
 * the ids each request's call takes, the bus the streams listen on, and the
 * platform the router serves from.
 */
type ApiInfrastructure =
	| Egress.Service
	| Database
	| ServerSettings.Service
	| Authentication.Service
	| SessionAuthentication.Service
	| WebhookAuthentication.Service
	| Ids.Service
	| EventBus.Service
	| HttpRouter.HttpRouter
	| Layer.Success<typeof HttpServer.layerServices>;

/**
 * The request as a web `Request`, for better-auth.
 *
 * Built from the body `limitJsonBody` already read and cached, because the
 * original stream has been consumed by then.
 */
function toWebRequest(request: HttpServerRequest.HttpServerRequest): Effect.Effect<Request> {
	return Effect.gen(function* () {
		const url = HttpServerRequest.toURL(request);
		if (url._tag === "None") {
			return yield* Effect.die(new Error("Unparseable request URL"));
		}
		const body = HttpMethod.hasBody(request.method) ? yield* request.text : undefined;
		return new Request(url.value, { method: request.method, headers: request.headers, body });
	}).pipe(Effect.orDie);
}

/** What happens to every request, the outermost first. */
function everyRequest(
	origins: readonly string[],
	contentOrigin: string | undefined,
	ids: Ids.Interface,
) {
	const cors = HttpMiddleware.cors({
		allowedOrigins: origins,
		allowedHeaders: ["content-type", "idempotency-key", "last-event-id"],
		credentials: true,
	});
	const cookieOrigin = requireCookieOrigin(origins);
	const contentHostOnlyPages = onlyPagesOnContentHost(contentOrigin);
	return (effect: Effect.Effect<HttpServerResponse.HttpServerResponse, Types.unhandled>) => {
		const serve = contentHostOnlyPages(
			cors(
				serverTiming(
					defectsAsInternal(ids, unknownRouteAsNotFound(serveRenamedPaths(cookieOrigin(effect)))),
				),
			),
		);
		return Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
			carriesPrivateLink(request) ? HttpMiddleware.withLoggerDisabled(serve) : serve,
		);
	};
}

/**
 * A defect is logged and answers `InternalServerError`. Its message may name a
 * table, a query or a file path, so it goes to the log and not to the caller,
 * who gets a reference id that finds the log entry.
 */
function defectsAsInternal<E, R>(
	ids: Ids.Interface,
	effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
	HttpServerResponse.HttpServerResponse,
	E,
	R | HttpServerRequest.HttpServerRequest
> {
	return Effect.catchDefect(effect, (defect) =>
		Effect.gen(function* () {
			const reference = yield* ids.random;
			const request = yield* HttpServerRequest.HttpServerRequest;
			const detail = carriesPrivateLink(request)
				? withoutParameters("Private link request failed", defect)
				: defect;
			yield* Effect.logError("Request failed", detail).pipe(Effect.annotateLogs({ reference }));
			return failureResponse(
				InternalServerError,
				new InternalServerError({
					// The reference is an id minted here, never text from the defect.
					message: userText`Something unexpected went wrong. Reference: ${UserText.unchecked(reference)}`,
					reference,
				}),
			);
		}),
	);
}

/** A path no route matches answers `NotFound` in the API's error shape, like any other. */
function unknownRouteAsNotFound<E, R>(
	effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> {
	return Effect.catchIf(
		effect,
		(error) => HttpServerError.isHttpServerError(error) && error.reason._tag === "RouteNotFound",
		() =>
			Effect.succeed(
				failureResponse(
					NotFound,
					new NotFound({ message: userText`There's nothing at this address.` }),
				),
			),
	);
}

/**
 * How long the request took and which trace it is, in the `Server-Timing`
 * header: visible in the browser's network panel with no trace backend at
 * all, and the trace id finds the full trace when there is one.
 */
function serverTiming<E, R>(
	effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<HttpServerResponse.HttpServerResponse, E, R> {
	return Effect.gen(function* () {
		const started = yield* Clock.currentTimeMillis;
		const response = yield* effect;
		const duration = (yield* Clock.currentTimeMillis) - started;
		const span = yield* Effect.option(Effect.currentParentSpan);
		const trace = span._tag === "Some" ? `, trace;desc="${span.value.traceId}"` : "";
		return HttpServerResponse.setHeader(response, "server-timing", `app;dur=${duration}${trace}`);
	});
}
