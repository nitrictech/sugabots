import { API_BASE_PATH } from "@sugabots/contracts/http/base-path";
import inventory from "@sugabots/contracts/http/http-api.json" with { type: "json" };
import * as FindMyWay from "effect/http/FindMyWay";
import { renamedPaths, renamedTarget } from "./http/route-aliases.ts";

/**
 * Which database a request to the gateway belongs to: the installation's
 * directory, one workspace by its id or slug, the workspace whose last eight
 * id digits are `key`, the workspace an invitation's listing names, or none,
 * because no route answers the request.
 */
export type Route =
	| { readonly kind: "directory" }
	| { readonly kind: "workspace"; readonly reference: string }
	| { readonly kind: "key"; readonly key: string; readonly webhook?: true }
	| { readonly kind: "invitation"; readonly id: string }
	| { readonly kind: "unknown" };

/**
 * Classifies a request by the route the server's router would serve it at,
 * matching its path as the router does: decoded, case-insensitive, with
 * doubled and trailing slashes ignored and the path ending at `;`. Workspace setup and opening a page
 * carry the routing information in the body. Read a bounded clone so
 * the server can still parse and validate the request.
 */
export async function workspaceRoute(request: Request): Promise<Route> {
	const url = new URL(request.url);
	const target = url.pathname + url.search;
	const upgrade = request.method === "GET" ? upgradeRoute(url.pathname) : undefined;
	if (upgrade) return upgrade;
	const { method } = request;
	const path = renamedTarget(aliases, method, target) ?? target;
	const found =
		router.find(method, path) ?? (method === "HEAD" ? router.find("GET", path) : undefined);
	if (!found) return unknown;
	const { handler, params, searchParams } = found;
	if (handler === "/workspace-setup/complete" || handler === "/pages/open")
		return routeFromBody(request, handler);
	if (CALLBACK_PATHS.has(handler)) {
		const state = searchParams.state;
		return typeof state === "string" ? keyPrefixRoute(state) : unknown;
	}
	if (params.workspace !== undefined) return workspaceReferenceRoute(params.workspace);
	const invitation = params.invitationId;
	if (invitation !== undefined)
		return UUID.test(invitation) ? { kind: "invitation", id: invitation.toLowerCase() } : unknown;
	const firstId = Object.keys(params).find((name) => name === "id" || name.endsWith("Id"));
	if (firstId) {
		const route = idKeyRoute(params[firstId]);
		return route.kind === "key" && handler.startsWith("/webhooks/")
			? { ...route, webhook: true }
			: route;
	}
	return DIRECT.has(handler) ? directory : unknown;
}

// Use the actual router and the checked-in contract for both exact and
// parameterized paths. New global endpoints need explicit admission here.
const router = FindMyWay.make<string>();
for (const { route } of [
	...Object.values(inventory.operations),
	...Object.values(inventory.ownEndpoints),
]) {
	const [method, path] = route.split(" ");
	if (!method || !path) throw new Error("Invalid HTTP contract");
	router.on(method, `${API_BASE_PATH}${path}`, path);
}
router.all(`${API_BASE_PATH}/auth/*`, "/auth/*");
const aliases = renamedPaths();
const DIRECT = new Set([
	"/auth/*",
	"/health",
	"/workspaces",
	"/me",
	"/me/events",
	"/notifications",
	"/notifications/presence",
	"/notifications/test",
	"/referral-link",
	"/referral-link/reset",
]);

const unknown: Route = { kind: "unknown" };
const directory: Route = { kind: "directory" };

/** The longest page token the server opens, `MAX_URL_CHARACTERS` in `@sugabots/contracts`. */
const MAX_PAGE_TOKEN_LENGTH = 2_048;

/** The most of a JSON body the server reads, `MAX_JSON_BODY_BYTES` in `http/validation.ts`. */
const MAX_JSON_BODY_BYTES = 64 * 1024;

/** `PAGE_PATH` in `@sugabots/core/files/pages`. Pages are served beside the API, not under it. */
const PAGE_PATH = "/pages";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SLUG_LENGTH = 48;
const KEY_PREFIX = /^[0-9a-f]{8}/;

/** The sign-in callbacks, whose `state` starts with the key of the workspace that began the sign-in. */
const CALLBACK_PATHS = new Set([
	"/connectors/oauth/callback",
	"/connectors/github/made",
	"/connectors/github/installed",
]);

/**
 * The WebSockets the server answers before its router, by these exact
 * spellings of their paths, `desktopViewerEndpoint` and
 * `liveDocumentEndpoint` in `@sugabots/contracts`.
 */
const DESKTOP_VIEWER_PATH = new RegExp(`^${API_BASE_PATH}/chats/([^/]+)/bots/([^/]+)/desktop$`);
const LIVE_DOCUMENT_PATH = new RegExp(`^${API_BASE_PATH}/files/([^/]+)/live$`);

/** The route of a page or a WebSocket, which the server finds by their raw paths. */
function upgradeRoute(pathname: string): Route | undefined {
	if (pathname.startsWith(`${PAGE_PATH}/`)) {
		const token = pathname.slice(PAGE_PATH.length + 1);
		if (token.includes("/") || token.length > MAX_PAGE_TOKEN_LENGTH) return unknown;
		return keyPrefixRoute(token);
	}
	const desktop = DESKTOP_VIEWER_PATH.exec(pathname);
	if (desktop) return idKeyRoute(decodeOrUndefined(desktop[1] ?? ""));
	const live = LIVE_DOCUMENT_PATH.exec(pathname);
	if (live) return idKeyRoute(decodeOrUndefined(live[1] ?? ""));
	return undefined;
}

function workspaceReferenceRoute(reference: string): Route {
	if (UUID.test(reference)) return { kind: "workspace", reference: reference.toLowerCase() };
	if (reference.length <= MAX_SLUG_LENGTH && SLUG.test(reference)) {
		return { kind: "workspace", reference };
	}
	return unknown;
}

/** A server-minted id's route: its workspace's key is its last eight hex digits. */
function idKeyRoute(id: string | undefined): Route {
	if (id === undefined || !UUID.test(id)) return unknown;
	return { kind: "key", key: id.slice(-8).toLowerCase() };
}

/** A secret token's route: it starts with its workspace's key, in lower case. */
function keyPrefixRoute(token: string): Route {
	const key = KEY_PREFIX.exec(token)?.[0];
	return key ? { kind: "key", key } : unknown;
}

async function routeFromBody(
	request: Request,
	handler: "/workspace-setup/complete" | "/pages/open",
): Promise<Route> {
	const text = await readBoundedText(request.clone(), MAX_JSON_BODY_BYTES);
	if (text === undefined) return unknown;
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return unknown;
	}
	if (typeof body !== "object" || !body) return unknown;
	if (handler === "/pages/open") {
		if (
			!("token" in body) ||
			typeof body.token !== "string" ||
			body.token.length > MAX_PAGE_TOKEN_LENGTH
		)
			return unknown;
		return keyPrefixRoute(body.token);
	}
	if (!("workspaceId" in body)) return unknown;
	const { workspaceId } = body;
	if (typeof workspaceId !== "string" || !UUID.test(workspaceId)) return unknown;
	return { kind: "workspace", reference: workspaceId.toLowerCase() };
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string | undefined> {
	if (!request.body) return undefined;
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let length = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			length += value.byteLength;
			if (length > maxBytes) {
				// A clone's cancel settles only once the original is cancelled too.
				reader.cancel().catch(() => {});
				return undefined;
			}
			chunks.push(value);
		}
	} catch {
		return undefined;
	}
	const bytes = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		return undefined;
	}
}

function decodeOrUndefined(text: string): string | undefined {
	try {
		return decodeURIComponent(text);
	} catch {
		return undefined;
	}
}
