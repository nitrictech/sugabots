import type {
	DurableObjectNamespace,
	ExportedHandler,
	Fetcher,
	Response as WorkerResponse,
} from "@cloudflare/workers-types";
import { API_BASE_PATH } from "@sugabots/contracts/http/base-path";
import { staticAsset } from "./assets.ts";
import { eventResponse } from "./event-response.ts";
import {
	admissionHeader,
	clientAddressHeader,
	directoryName,
	eventPath,
	eventSocketHeader,
} from "./partition/protocol.ts";
import type { Server, Workspace } from "./worker.ts";
import { workspaceRoute } from "./workspace-route.ts";

declare const Request: typeof import("@cloudflare/workers-types").Request;
declare const Response: typeof import("@cloudflare/workers-types").Response;

interface Bindings {
	readonly WORKSPACES: DurableObjectNamespace<Workspace>;
	readonly SERVER: DurableObjectNamespace<Server>;
	readonly PUBLIC_URL?: string;
	readonly TRUST_PROXY?: string;
	readonly CONTENT_ORIGIN?: string;
	readonly WEB?: Fetcher;
}

/** With a direct workerd socket this is the actual TCP peer, including a
 * port. Never configure cfBlobHeader on the public socket. That would let
 * clients supply their own metadata. */
function peerAddress(peer: unknown) {
	if (typeof peer !== "string") return;
	const ipv6 = /^\[([a-fA-F\d:%.]+)\]:\d+$/.exec(peer);
	if (ipv6) return ipv6[1];
	return /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(peer)?.[1];
}

/** On Cloudflare static requests go straight to Workers Static Assets. On
 * one host workerd gives this Worker read-only access to the web build.
 * Only the API and page frame requests wake the Durable Object.
 */
export default {
	async fetch(request, env): Promise<WorkerResponse> {
		const url = new URL(request.url);
		const content = env.CONTENT_ORIGIN && url.host === new URL(env.CONTENT_ORIGIN).host;
		if (content) {
			if (request.method !== "GET" || !url.pathname.startsWith("/pages/"))
				return new Response(null, { status: 404 });
		} else {
			if (!env.PUBLIC_URL || new URL(env.PUBLIC_URL).host !== url.host)
				return new Response(null, { status: 421 });
			if (url.pathname === "/pages" || url.pathname.startsWith("/pages/"))
				return new Response(null, { status: 404 });
			if (url.pathname !== API_BASE_PATH && !url.pathname.startsWith(`${API_BASE_PATH}/`)) {
				return staticAsset(env.WEB, request, url);
			}
		}
		// A proxy must be the only way to reach the socket and set or append
		// the real address. Hosted Workers receive it directly from Cloudflare.
		const peer = peerAddress(request.cf?.clientIp);
		const address = env.WEB
			? env.TRUST_PROXY === "true"
				? request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || peer
				: peer
			: request.headers.get("cf-connecting-ip");
		const forwarded = new Request(request);
		forwarded.headers.delete("cf-connecting-ip");
		forwarded.headers.delete("x-forwarded-for");
		forwarded.headers.set(clientAddressHeader, address || "127.0.0.1");
		forwarded.headers.delete(admissionHeader);
		forwarded.headers.delete(eventSocketHeader);
		const directory = env.SERVER.getByName(directoryName);
		// The API's CORS middleware handles preflight before matching routes.
		if (forwarded.method === "OPTIONS") return directory.fetch(forwarded);
		const route = await workspaceRoute(forwarded as unknown as globalThis.Request);
		const events = !content && forwarded.method === "GET" && eventPath.test(url.pathname);
		if (route.kind === "directory") {
			if (!events) return directory.fetch(forwarded);
			forwarded.headers.set("upgrade", "websocket");
			forwarded.headers.set(eventSocketHeader, "1");
			const response = await directory.fetch(forwarded);
			return response.webSocket
				? eventResponse(
						response,
						response.webSocket,
						forwarded.signal,
						Number(response.headers.get(eventSocketHeader)),
					)
				: response;
		}
		const missing = (headers?: Headers) =>
			Response.json(
				{ _tag: "NotFound", message: "There's nothing at this address." },
				{ status: 404, headers },
			);
		if (route.kind === "unknown") return missing();
		const webhook = route.kind === "key" && route.webhook;
		// The content host returns an empty frame. The viewer requests the HTML
		// from the app with its own session. Webhooks use a delivery secret.
		if (content || webhook) forwarded.headers.delete("cookie");
		if (content) forwarded.headers.delete("authorization");
		const resolved = await directory.resolve(route, {
			events,
			origin: forwarded.headers.get("origin"),
			webSocket: forwarded.headers.get("upgrade")?.toLowerCase() === "websocket",
			credentials:
				content || webhook
					? undefined
					: {
							cookie: forwarded.headers.get("cookie"),
							authorization: forwarded.headers.get("authorization"),
						},
		});
		if ("refused" in resolved) {
			if (resolved.refused === 403) return new Response("Untrusted origin", { status: 403 });
			const headers = new Headers({ "cache-control": "no-store", vary: "Origin" });
			if (resolved.origin) {
				headers.set("access-control-allow-origin", resolved.origin);
				headers.set("access-control-allow-credentials", "true");
			}
			if (resolved.refused === 404) return missing(headers);
			return Response.json(
				{ _tag: "Unauthorized", message: "Invalid or expired session" },
				{ status: 401, headers },
			);
		}
		if (!webhook) forwarded.headers.delete("authorization");
		if (forwarded.headers.has("cookie")) forwarded.headers.set("cookie", "authenticated=1");
		if (resolved.admission)
			forwarded.headers.set(
				admissionHeader,
				encodeURIComponent(JSON.stringify(resolved.admission)),
			);
		if (events) {
			forwarded.headers.set("upgrade", "websocket");
			forwarded.headers.set(eventSocketHeader, "1");
		}
		let response = await env.WORKSPACES.getByName(resolved.workspaceId).fetch(forwarded);
		if (events && response.webSocket) {
			response = eventResponse(
				response,
				response.webSocket,
				forwarded.signal,
				resolved.lifetimeMs ?? 0,
			);
		}
		if (content || !resolved.cookies?.length || response.webSocket) return response;
		const renewed = new Response(response.body, response);
		for (const cookie of resolved.cookies) renewed.headers.append("set-cookie", cookie);
		return renewed;
	},
} satisfies ExportedHandler<Bindings>;
