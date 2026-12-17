import type { Fetcher } from "@cloudflare/workers-types";
import { sessionsFromCookies } from "@sugabots/core/authentication/testing";
import { Operations } from "@sugabots/core/operations/registry";
import { Egress } from "@sugabots/core/providers/network/egress";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { unimplemented } from "@sugabots/core/testing";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import { Cookies } from "effect/http";
import { Authentication } from "../../src/auth/authentication.ts";
import { DesktopViewerTiming, upgradeDesktopViewer } from "../../src/http/desktop-viewer.ts";

/** `WEB_ORIGIN` of `app.test-support.ts`, which the test opens the viewer from. */
const WEB_ORIGIN = "http://localhost:5173";
const PASSWORD = "Abc-12_x";

/** How each case's desktop is opened, chosen by the viewer address's `case` query. */
const CASES = {
	open: { password: PASSWORD, ended: Effect.never, maxAge: "30 minutes" },
	revoked: { password: PASSWORD, ended: Effect.void, maxAge: "30 minutes" },
	expired: { password: PASSWORD, ended: Effect.never, maxAge: "200 millis" },
	wrongPassword: { password: "not-it", ended: Effect.never, maxAge: "30 minutes" },
} as const;

interface Env {
	readonly DESKTOP: Fetcher;
}

const signedIn = {
	id: "0199a3a0-0000-7000-8000-0000000000ff",
	email: "sam@example.com",
	name: "Sam",
	image: null,
};

/**
 * The desktop viewer on workerd, with everything but the relay doubled: a
 * cookie of `session=good` is Sam's session, `computers.viewDesktop` opens
 * the stand-in desktop with the case's password and ends as the case says,
 * and the provider's WebSocket is the real egress client sent to the
 * stand-in desktop's service.
 */
function runtimeFor(env: Env, name: keyof typeof CASES) {
	const scenario = CASES[name];
	return ManagedRuntime.make(
		Layer.mergeAll(
			unimplemented(Authentication.Service, {
				identify: (headers) =>
					Effect.succeed(
						headers.get("cookie") === "session=good"
							? { member: signedIn, session: "session-of-sam", refreshedCookies: Cookies.empty }
							: undefined,
					),
			}),
			sessionsFromCookies,
			unimplemented(Operations.LongRunning, {
				"computers.viewDesktop": () =>
					Effect.succeed({
						stream: Stream.make({
							endpoint: {
								url: `http://desktop.internal/?password=${encodeURIComponent(scenario.password)}`,
								headers: {},
							},
							password: PASSWORD,
							control: true,
						}),
						ended: scenario.ended,
					}),
			}),
			unimplemented(Egress.Service, {
				providerWebSocket: Egress.createProviderWebSocket({
					allowPrivateNetwork: true,
					fetch: (input, init) => env.DESKTOP.fetch(input as string, init as never) as never,
				}),
			}),
			Layer.succeed(
				ServerSettings.Service,
				ServerSettings.fromUrls({
					isProduction: false,
					publicUrl: "http://localhost:3000",
					webAppUrl: WEB_ORIGIN,
				}),
			),
			Layer.succeed(DesktopViewerTiming, { maxAge: scenario.maxAge }),
		),
	);
}

const runtimes = new Map<string, ReturnType<typeof runtimeFor>>();

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		const name = (new URL(request.url).searchParams.get("case") ?? "open") as keyof typeof CASES;
		const runtime = runtimes.get(name) ?? runtimeFor(env, name);
		runtimes.set(name, runtime);
		return (
			upgradeDesktopViewer(request, await runtime.context()) ??
			new Response("Not the desktop viewer", { status: 404 })
		);
	},
};
