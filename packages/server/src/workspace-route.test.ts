import { readFileSync } from "node:fs";
import {
	CONNECTOR_OAUTH_REDIRECT_PATH,
	CONNECTOR_SIGN_IN_CALLBACK_PATH,
} from "@sugabots/contracts";
import {
	API_BASE_PATH,
	desktopViewerEndpoint,
	liveDocumentEndpoint,
} from "@sugabots/contracts/http";
import { MAX_URL_CHARACTERS } from "@sugabots/contracts/urls";
import { PAGE_PATH } from "@sugabots/core/files/pages";
import { FindMyWay } from "effect/http";
import { describe, expect, it } from "vitest";
import { MAX_JSON_BODY_BYTES } from "./http/validation.ts";
import { needsRecovery } from "./partition/protocol.ts";
import { type Route, workspaceRoute } from "./workspace-route.ts";

const ORIGIN = "https://sugabots.example";
const KEY = "0a1b2c3d";
const ID = `0199a3a0-0000-7000-8000-0000${KEY}`;
const OTHER_ID = "0199a3a0-0000-7000-8000-00000000ffff";
const WORKSPACE_ID = `0199a3a0-1111-7000-8000-0000${KEY}`;

interface InventoryEntry {
	readonly route: string;
}
const inventory = JSON.parse(
	readFileSync(new URL("../../contracts/src/http/http-api.json", import.meta.url), "utf8"),
) as {
	readonly operations: Record<string, InventoryEntry>;
	readonly ownEndpoints: Record<string, InventoryEntry>;
};
const ROUTES = [
	...Object.values(inventory.operations),
	...Object.values(inventory.ownEndpoints),
].map(({ route }) => {
	const [method = "", path = ""] = route.split(" ");
	return { method, path };
});

function route(method: string, target: string, init: RequestInit = {}): Promise<Route> {
	return workspaceRoute(new Request(`${ORIGIN}${target}`, { method, ...init }));
}

function sampleParam(name: string): string {
	if (name === "workspace") return "acme";
	if (name === "kind") return "project";
	if (name === "emoji") return "%F0%9F%91%8D";
	if (name === "host") return "example.com";
	if (name === "version") return "3";
	if (name === "key") return "compact";
	return "x";
}

const isIdParam = (name: string) => name === "id" || name.endsWith("Id");

/** The path with each parameter filled in, the first id holding the workspace's key and any later one another. */
function fill(path: string): string {
	let firstId = true;
	return path.replaceAll(/:(\w+)/g, (_, name: string) => {
		if (!isIdParam(name)) return sampleParam(name);
		const filled = firstId ? ID : OTHER_ID;
		firstId = false;
		return filled;
	});
}

const SIGN_IN_CALLBACKS = new Set([
	"/connectors/oauth/callback",
	"/connectors/github/made",
	"/connectors/github/installed",
]);

/** What each route belongs to, as the routing rules state it. */
function expectedRoute(method: string, path: string): Route {
	if (path === "/pages/open") return { kind: "key", key: KEY };
	if (path === "/workspace-setup/complete") return { kind: "workspace", reference: WORKSPACE_ID };
	if (SIGN_IN_CALLBACKS.has(path)) return { kind: "key", key: KEY };
	if (path.startsWith("/webhooks/")) return { kind: "key", key: KEY, webhook: true };
	if (path.includes(":workspace")) return { kind: "workspace", reference: "acme" };
	if (path.includes(":invitationId")) return { kind: "invitation", id: ID };
	if (/:(\w*Id|id)\b/.test(path)) return { kind: "key", key: KEY };
	expect(method).toMatch(/^(GET|POST|PUT|PATCH|DELETE)$/);
	return { kind: "directory" };
}

function requestFor(method: string, path: string): [string, RequestInit] {
	const target = `${API_BASE_PATH}${fill(path)}`;
	if (path === "/pages/open")
		return [target, { body: JSON.stringify({ token: `${KEY}v1.a.b.c` }) }];
	if (path === "/workspace-setup/complete") {
		return [
			target,
			{
				body: JSON.stringify({ workspaceId: WORKSPACE_ID, botId: OTHER_ID }),
				headers: { "content-type": "application/json" },
			},
		];
	}
	if (SIGN_IN_CALLBACKS.has(path)) return [`${target}?state=${KEY}sealed&code=1`, {}];
	return [target, method === "GET" || method === "DELETE" ? {} : { body: "{}" }];
}

describe("workspaceRoute", () => {
	it("routes every operation and endpoint in the HTTP API", async () => {
		expect(ROUTES.length).toBeGreaterThanOrEqual(170);
		for (const { method, path } of ROUTES) {
			const [target, init] = requestFor(method, path);
			expect(await route(method, target, init), `${method} ${path}`).toEqual(
				expectedRoute(method, path),
			);
		}
	});

	it("routes accounts, sessions and the workspace list to the directory", async () => {
		for (const [method, target] of [
			["GET", "/api/workspaces"],
			["POST", "/api/workspaces"],
			["GET", "/api/me"],
			["PATCH", "/api/me"],
			["GET", "/api/me/events"],
			["GET", "/api/notifications"],
			["PUT", "/api/notifications/presence"],
			["GET", "/api/health"],
			["HEAD", "/api/health"],
			["GET", "/api/referral-link"],
			["POST", "/api/auth/sign-in/email"],
			["GET", "/api/auth/get-session"],
			["POST", "/api/AUTH/sign-up/email"],
		] as const) {
			expect(await route(method, target), `${method} ${target}`).toEqual({ kind: "directory" });
		}
	});

	it("routes a notification setting for a project or bot by its id", async () => {
		expect(await route("PUT", `/api/notifications/bot/${ID}/mute`, { body: "{}" })).toEqual({
			kind: "key",
			key: KEY,
		});
	});

	it("keeps a workspace's id or slug, lowercasing an id as the server does", async () => {
		expect(await route("GET", `/api/workspaces/${WORKSPACE_ID.toUpperCase()}/bots`)).toEqual({
			kind: "workspace",
			reference: WORKSPACE_ID,
		});
		expect(await route("GET", "/api/workspaces/team-42/projects")).toEqual({
			kind: "workspace",
			reference: "team-42",
		});
	});

	it("lowercases an id's key", async () => {
		expect(await route("GET", `/api/chats/${ID.toUpperCase()}`)).toEqual({
			kind: "key",
			key: KEY,
		});
	});

	it("answers unknown for paths, methods and references no route takes", async () => {
		for (const [method, target] of [
			["GET", "/api"],
			["GET", "/api/nothing"],
			["POST", "/api/me"],
			["GET", "/api/workspaces/acme/nothing"],
			["GET", "/api/workspaces/Acme/bots"],
			["GET", "/api/workspaces/acme%2Fother/bots"],
			["GET", "/api/workspaces/-acme/bots"],
			["GET", `/api/workspaces/${"a".repeat(49)}/bots`],
			["GET", "/api/chats/not-an-id"],
			["GET", `/api/chats/${ID.slice(0, -1)}`],
			["GET", "/api/invitations/not-an-id"],
			["GET", "/api/workspaces/acme%zz/bots"],
			["GET", "/index.html"],
		] as const) {
			expect(await route(method, target), `${method} ${target}`).toEqual({ kind: "unknown" });
		}
	});

	it("routes an invitation by its whole id", async () => {
		expect(await route("POST", `/api/invitations/${ID.toUpperCase()}/accept`)).toEqual({
			kind: "invitation",
			id: ID,
		});
	});

	it("routes renamed paths as the paths that replaced them", async () => {
		const query = `?state=${KEY}sealed`;
		for (const [method, target, expected] of [
			["POST", `/api/hooks/triggers/${ID}`, { kind: "key", key: KEY, webhook: true }],
			["POST", `/api/hooks/routines/${ID}`, { kind: "key", key: KEY, webhook: true }],
			["POST", `/api/HOOKS/connections/${ID}/`, { kind: "key", key: KEY, webhook: true }],
			["GET", `/api/connections/github/made${query}`, { kind: "key", key: KEY }],
			["GET", `/api/connections/github/installed/${query}`, { kind: "key", key: KEY }],
			["GET", `/api${CONNECTOR_OAUTH_REDIRECT_PATH}${query}`, { kind: "key", key: KEY }],
			["GET", `/api${CONNECTOR_SIGN_IN_CALLBACK_PATH}${query}`, { kind: "key", key: KEY }],
			["POST", `/api/hooks/triggers/${ID}/extra`, { kind: "unknown" }],
			["GET", "/api/connections/github/made/extra", { kind: "unknown" }],
		] as const) {
			expect(await route(method, target), `${method} ${target}`).toEqual(expected);
		}
	});

	it("routes a sign-in callback only by one state that starts with a key", async () => {
		const callback = "/api/connectors/oauth/callback";
		for (const [query, expected] of [
			[`?state=${KEY}rest&code=1`, { kind: "key", key: KEY }],
			["?code=1", { kind: "unknown" }],
			[`?state=${KEY.toUpperCase()}rest`, { kind: "unknown" }],
			["?state=0a1b2c", { kind: "unknown" }],
			[`?state=${KEY}a&state=ffffffffb`, { kind: "unknown" }],
		] as const) {
			expect(await route("GET", `${callback}${query}`), query).toEqual(expected);
		}
		// The router ends the path at `;` and reads the query from there, `?` and all.
		expect(await route("GET", `${callback};state=ffffffff?state=${KEY}`)).toEqual({
			kind: "key",
			key: "ffffffff",
		});
	});

	it("routes desktops and live documents by their raw paths, as the server finds them", async () => {
		const desktop = `${API_BASE_PATH}${desktopViewerEndpoint.path.replace(":chatId", ID).replace(":botId", OTHER_ID)}`;
		const live = `${API_BASE_PATH}${liveDocumentEndpoint.path.replace(":fileId", ID)}`;
		expect(await route("GET", desktop)).toEqual({ kind: "key", key: KEY });
		expect(await route("GET", live)).toEqual({ kind: "key", key: KEY });
		expect(await route("GET", `${live}/`)).toEqual({ kind: "unknown" });
		expect(await route("GET", live.toUpperCase())).toEqual({ kind: "unknown" });
		expect(await route("POST", live)).toEqual({ kind: "unknown" });
	});

	it("routes a page by the key its token starts with", async () => {
		const token = `${KEY}${"x".repeat(MAX_URL_CHARACTERS - KEY.length)}`;
		expect(await route("GET", `${PAGE_PATH}/${token}`)).toEqual({ kind: "key", key: KEY });
		expect(await route("GET", `${PAGE_PATH}/${token}x`)).toEqual({ kind: "unknown" });
		expect(await route("GET", `${PAGE_PATH}/zz${KEY}`)).toEqual({ kind: "unknown" });
		expect(await route("GET", `${PAGE_PATH}/${KEY}/more`)).toEqual({ kind: "unknown" });
		expect(await route("POST", `${PAGE_PATH}/${KEY}`)).toEqual({ kind: "unknown" });
	});

	it("routes the signed-in viewer by the sealed page token and preserves the body", async () => {
		const target = "/api/pages/open";
		const body = JSON.stringify({ token: `${KEY}v1.a.b.c` });
		const request = new Request(ORIGIN + target, { method: "POST", body });
		expect(await workspaceRoute(request)).toEqual({ kind: "key", key: KEY });
		expect(await request.text()).toBe(body);
		for (const token of [undefined, 1, `zz${KEY}`, KEY + "x".repeat(MAX_URL_CHARACTERS)]) {
			expect(
				await route("POST", target, { body: JSON.stringify({ token, workspaceId: WORKSPACE_ID }) }),
			).toEqual({ kind: "unknown" });
		}
	});

	describe("workspace setup", () => {
		const target = "/api/workspace-setup/complete";

		it("leaves the body, streamed or not, for the server", async () => {
			const body = JSON.stringify({ workspaceId: WORKSPACE_ID, botId: OTHER_ID });
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					const bytes = new TextEncoder().encode(body);
					controller.enqueue(bytes.slice(0, 10));
					controller.enqueue(bytes.slice(10));
					controller.close();
				},
			});
			for (const sent of [body, stream]) {
				const request = new Request(`${ORIGIN}${target}`, {
					method: "POST",
					body: sent,
					duplex: "half",
				} as RequestInit);
				expect(await workspaceRoute(request)).toEqual({
					kind: "workspace",
					reference: WORKSPACE_ID,
				});
				expect(await request.text()).toBe(body);
			}
		});

		it("answers unknown for a body the server would refuse", async () => {
			const tooLong = JSON.stringify({
				workspaceId: WORKSPACE_ID,
				padding: "x".repeat(MAX_JSON_BODY_BYTES),
			});
			for (const body of [
				tooLong,
				"not json",
				"null",
				JSON.stringify({ workspaceId: "acme" }),
				JSON.stringify({ workspace: WORKSPACE_ID }),
			]) {
				const request = new Request(`${ORIGIN}${target}`, { method: "POST", body });
				expect(await workspaceRoute(request)).toEqual({ kind: "unknown" });
				expect(await request.text()).toBe(body);
			}
			expect(await route("POST", target)).toEqual({ kind: "unknown" });
		});
	});

	describe("matching paths as the server's router does", () => {
		const router = FindMyWay.make<string>();
		for (const { method, path } of ROUTES) router.on(method, `${API_BASE_PATH}${path}`, path);
		router.all(`${API_BASE_PATH}/auth/*`, "/auth/*");

		/** What the router's match belongs to, by the same rules as {@link expectedRoute}. */
		function routerRoute(method: string, target: string): Route["kind"] {
			const found =
				router.find(method, target) ?? (method === "HEAD" ? router.find("GET", target) : undefined);
			if (!found) return "unknown";
			if (found.handler === "/auth/*") return "directory";
			if (found.params.workspace !== undefined) return "workspace";
			if (found.params.invitationId !== undefined) return "invitation";
			return Object.keys(found.params).some((name) => name === "id" || name.endsWith("Id"))
				? "key"
				: "directory";
		}

		it("agrees with the router on spellings meant to confuse it", async () => {
			for (const [method, target] of [
				["GET", "/API/Workspaces/acme/BOTS"],
				["GET", "/api/ME"],
				["GET", "/api/me/"],
				["GET", "//api//me//"],
				["GET", "/api/%6De"],
				["GET", "/api/%77orkspaces/acme/bots"],
				["GET", "/api/workspaces%2Facme/bots"],
				["GET", "/api/me%2F..%2Fworkspaces/acme/bots"],
				["GET", "/api/me;/workspaces/acme/bots"],
				["GET", "/api/workspaces/acme;/bots"],
				["GET", "/api/workspaces;x"],
				["DELETE", "/api/workspaces/acme;x"],
				["GET", "/api/workspaces/acme%3B/bots"],
				["GET", "/api/workspaces/acme%25/bots"],
				["GET", "/api/workspaces/acme%2525/bots"],
				["POST", "/api/auth%2Fsign-in/email"],
				["POST", "/api/auth/../workspaces/acme/bots"],
				["POST", "/api/auth/%2e%2e/workspaces/acme/bots"],
				["GET", "/api/me/%2e%2e/workspaces/acme/bots"],
				["GET", `/api/chats/${ID}%2F`],
				["GET", `/api/workspaces/${"a".repeat(101)}/bots`],
				["GET", `/api/chats/${ID}?x=/workspaces/acme`],
				["HEAD", "/api/workspaces/acme/bots"],
				["OPTIONS", "/api/workspaces/acme/bots"],
			] as const) {
				const url = new URL(`${ORIGIN}${target}`);
				const actual = (await route(method, target)).kind;
				const expected = routerRoute(method, url.pathname + url.search);
				// Validation may refuse what the router matches, never the reverse.
				if (expected === "unknown" || actual !== "unknown") {
					expect(actual, `${method} ${target}`).toBe(expected);
				}
				if (expected === "directory") expect(actual, `${method} ${target}`).toBe("directory");
			}
		});
	});
});

it("arms recovery for sign-in links and writes without waking an idle chat for presence, typing or reads", () => {
	const recovery = (method: string, path: string) =>
		needsRecovery(new Request(`${ORIGIN}${API_BASE_PATH}${path}`, { method }));
	for (const callback of [
		"/auth/verify-email",
		"/connectors/github/made",
		"/connectors/github/installed",
		CONNECTOR_OAUTH_REDIRECT_PATH,
		CONNECTOR_SIGN_IN_CALLBACK_PATH,
	]) {
		expect(recovery("GET", callback)).toBe(true);
		expect(recovery("HEAD", callback)).toBe(false);
	}
	expect(recovery("GET", "/me")).toBe(false);
	for (const path of ["/notifications/presence", "/chats/:chatId/typing"]) {
		const route = ROUTES.find((item) => item.path === path);
		if (!route) throw new Error(`Missing transient route ${path}`);
		expect(recovery(route.method, path.replace(":chatId", WORKSPACE_ID))).toBe(false);
	}
	expect(recovery("GET", `/chats/${WORKSPACE_ID}`)).toBe(false);
	expect(recovery("POST", `/chats/${WORKSPACE_ID}/messages`)).toBe(true);
});
