import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { Effect } from "effect";
import { type HttpServerRequest, HttpServerResponse } from "effect/http";
import { Authentication } from "../auth/authentication.ts";

export const makeWebSocketAuthentication = Effect.gen(function* () {
	const authentication = yield* Authentication.Service;
	const sessions = yield* SessionAuthentication.Service;
	const trusted = new Set((yield* ServerSettings.Service).trustedOrigins);
	return (request: HttpServerRequest.HttpServerRequest) =>
		Effect.gen(function* () {
			// Any page the browser visits can open a WebSocket here with the
			// member's cookie, so only the web app's own origin may.
			if (!request.headers.origin || !trusted.has(request.headers.origin)) {
				return { refusal: HttpServerResponse.text("Untrusted origin", { status: 403 }) };
			}
			const headers = new Headers(request.headers);
			const holder = yield* authentication.identify(headers);
			const principal = yield* sessions.authenticate(headers).pipe(
				Effect.provideService(SessionAuthentication.Cookies, {
					read: () => Effect.succeed(holder && { session: holder.session, userId: holder.user.id }),
				}),
				Effect.option,
			);
			if (principal._tag === "None") {
				return { refusal: HttpServerResponse.text("Sign in first", { status: 401 }) };
			}
			return { principal: principal.value };
		});
});
