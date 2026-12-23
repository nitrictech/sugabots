import type {
	DurableObjectState,
	Fetcher,
	Request as WorkerRequest,
} from "@cloudflare/workers-types";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { BlobStore } from "@sugabots/core/blob-store/blob-store";
import { initialize } from "@sugabots/core/database/bootstrap";
import { query } from "@sugabots/core/database/database";
import type { Audience } from "@sugabots/core/database/events/audience";
import { EventBus } from "@sugabots/core/database/events/bus";
import { mayStillBeTold } from "@sugabots/core/notifications/recipients";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { processLayer } from "@sugabots/core/tiers";
import { WorkflowEngines } from "@sugabots/workflow/engine";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { Cookies, HttpRouter } from "effect/http";
import { Authentication } from "./auth/authentication.ts";
import { apiLayer } from "./http/app.ts";
import { upgradeDesktopViewer } from "./http/desktop-viewer.ts";
import { EventSockets } from "./http/event-sockets.ts";
import { upgradeLiveDocument } from "./http/live-documents.ts";
import { type Placement, services } from "./index.ts";
import { directorySchema, workspaceSchema } from "./partition/schema.ts";
import * as upkeep from "./upkeep.ts";
import type { Bindings } from "./worker.ts";

// The Fetch API supplied by the binding and the one seen by Effect have
// distinct TypeScript declarations for the same runtime request and response.
function bindingFetch(service: Fetcher) {
	return (input: Request | string | URL, init?: RequestInit) =>
		service.fetch(
			new Request(input, init) as unknown as WorkerRequest,
		) as unknown as Promise<Response>;
}

function resources(env: Bindings) {
	const config: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (typeof value === "string") config[key] = value;
	}
	const { FILES, DISK, TRUSTED_EGRESS } = env;
	const blobs = FILES
		? BlobStore.r2Layer(FILES)
		: DISK && BlobStore.diskLayer({ fetch: bindingFetch(DISK) });
	if (!blobs) throw new Error("Missing R2 or disk storage for files");
	return {
		config,
		renderer: env.EXPORT_RENDERER,
		blobs,
		trusted: TRUSTED_EGRESS && bindingFetch(TRUSTED_EGRESS),
	};
}

export async function open(
	ctx: DurableObjectState,
	env: Bindings,
	placement: Placement,
	wake: (at: Date) => Promise<void>,
) {
	initialize(
		ctx.storage,
		placement.workspaceId,
		placement.workspaceId ? workspaceSchema : directorySchema,
	);
	const sockets = new EventSockets(
		ctx,
		placement.workspaceId,
		(request): Promise<Response> => handler(request),
	);
	const runtime = ManagedRuntime.make(
		services({
			...resources(env),
			storage: ctx.storage,
			placement: { ...placement, resumeSubscribers: sockets.resume },
			wake,
		}),
	);
	const context = await runtime.context();
	const { handler } = HttpRouter.toWebHandler(
		apiLayer.pipe(Layer.provide(processLayer(Layer.succeedContext(context)))),
		{ disableLogger: true },
	);
	const workflows = Context.get(context, WorkflowEngines.Service);
	const run = Effect.runPromiseWith(context);
	async function readSession(headers: Headers) {
		const authentication = Context.get(context, Authentication.Service);
		const sessions = Context.get(context, SessionAuthentication.Service);
		const identified = headers.has("cookie")
			? await run(authentication.identify(headers))
			: undefined;
		const principal = await run(
			sessions.authenticate(headers).pipe(
				Effect.provideService(SessionAuthentication.Cookies, {
					read: () =>
						Effect.succeed(
							identified && { session: identified.session, userId: identified.user.id },
						),
				}),
				Effect.catchTag("SessionInvalid", () => Effect.succeed(undefined)),
			),
		);
		return {
			principal,
			cookies: identified ? Cookies.toSetCookieHeaders(identified.refreshedCookies) : [],
		};
	}

	return {
		context,
		handler,
		sockets,
		upkeep,
		upgrade: (input: Request) =>
			upgradeDesktopViewer(input, context) ?? upgradeLiveDocument(input, context),
		bus: Context.get(context, EventBus.Service),
		run,
		readSession,
		trustedOrigins: Context.get(context, ServerSettings.Service).trustedOrigins,
		mayStillBeTold: (memberId: string, audience: Audience.Group) =>
			run(query((db) => mayStillBeTold(db, memberId, audience))),
		workflows,
	};
}
