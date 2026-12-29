import { testMember } from "@sugabots/contracts/testing";
import { seedMember } from "@sugabots/core/authentication/seed.test-support";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { closeDatabase, runOnPostgres } from "@sugabots/core/database/testing";
import { Files } from "@sugabots/core/files/files";
import { Operations } from "@sugabots/core/operations/registry";
import { operationsForTests } from "@sugabots/core/operations/testing";
import { buildWorld, signedIn } from "@sugabots/core/proofs/world.test-support";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { Effect, Layer } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import {
	BASE_URL,
	createTestApp,
	identifiedBy,
	sessionTokenIn,
	signedInWith,
	WEB_ORIGIN,
} from "./app.test-support.ts";

const CONTENT_ORIGIN = "https://pages.example-content.com";

const pageSettings = (contentOrigin: string) =>
	ServerSettings.fromUrls({
		isProduction: false,
		publicUrl: BASE_URL,
		webAppUrl: WEB_ORIGIN,
		contentOrigin,
	});

const withPages = (contentOrigin = CONTENT_ORIGIN) =>
	createTestApp(Layer.succeed(ServerSettings.Service, pageSettings(contentOrigin)));

/** A token longer than the router's limit for path parameters. */
const TOKEN = `v1.abc.def.${"x".repeat(150)}`;

const get = (app: ReturnType<typeof createTestApp>, origin: string, path: string) =>
	app.fetch(new Request(new URL(path, origin), { headers: { host: new URL(origin).host } }));

describe("pages on the content origin", () => {
	it("serves only the empty frame under its own sandboxing policy", async () => {
		const response = await get(withPages(), CONTENT_ORIGIN, `/pages/${TOKEN}`);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-security-policy")).toMatch(
			/^sandbox allow-scripts; default-src 'none';.*frame-ancestors http:\/\/localhost:3000 http:\/\/localhost:5173$/,
		);
		expect(response.headers.get("allow-csp-from")).toBe(WEB_ORIGIN);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(response.headers.get("cache-control")).toBe("private, no-store");
		expect(response.headers.get("referrer-policy")).toBe("no-referrer");
		// The frame's inline script starts the handoff to the app.
		expect(response.headers.get("content-security-policy")).toContain("script-src 'unsafe-inline'");
	});

	it("refuses malformed paths", async () => {
		expect((await get(withPages(), CONTENT_ORIGIN, "/pages/forged")).status).toBe(404);
	});

	it("serves nothing else there, not the API nor the web app", async () => {
		const app = withPages();

		expect((await get(app, CONTENT_ORIGIN, "/api/health")).status).toBe(404);
		expect((await get(app, CONTENT_ORIGIN, "/")).status).toBe(404);
	});

	it.each([
		"PAGES.example-content.com",
		"pages.example-content.com.",
		"pages.example-content.com:443",
		"pages.example-content.com:0443",
	])("knows the content origin when its host is sent as %s", async (host) => {
		const app = withPages();
		const sentTo = (path: string) =>
			app.fetch(new Request(new URL(path, CONTENT_ORIGIN), { headers: { host } }));

		expect((await sentTo(`/pages/${TOKEN}`)).status).toBe(200);
		expect((await sentTo("/api/health")).status).toBe(404);
	});

	it("knows a content origin configured with a trailing dot", async () => {
		const app = withPages("https://pages.example-content.com.");
		const sentTo = (path: string) =>
			app.fetch(
				new Request(new URL(path, CONTENT_ORIGIN), {
					headers: { host: "pages.example-content.com" },
				}),
			);

		expect((await sentTo(`/pages/${TOKEN}`)).status).toBe(200);
		expect((await sentTo("/api/health")).status).toBe(404);
	});

	it("tells another port on the content origin's hostname apart from it", async () => {
		const app = withPages("https://pages.example-content.com:8443");
		const sentTo = (host: string) =>
			app.fetch(new Request(new URL(`/pages/${TOKEN}`, CONTENT_ORIGIN), { headers: { host } }));

		expect((await sentTo("pages.example-content.com:8443")).status).toBe(200);
		expect((await sentTo("pages.example-content.com:80")).status).toBe(404);
	});

	it("serves no page from the app's own origin", async () => {
		expect((await get(withPages(), BASE_URL, `/pages/${TOKEN}`)).status).toBe(404);
	});

	it("has no page route without a content origin", async () => {
		const response = await get(createTestApp(), CONTENT_ORIGIN, `/pages/${TOKEN}`);

		expect(response.status).toBe(404);
		expect(response.headers.get("content-security-policy")).toBeNull();
	});
});

describe.skipIf(!process.env.DATABASE_URL)("opening a forwarded page address", () => {
	afterAll(closeDatabase);

	it("checks the viewer's current file access on every open", async () => {
		const { a, b } = await buildWorld();
		const outsider = await seedMember(b.workspace, "editor");
		const page = await runOnPostgres(
			Files.seedWrittenFile(
				{ chatId: a.chat, botId: a.pub.id },
				{ kind: "html", title: "Chart", content: "<p>private chart</p>" },
			),
		);
		const serverSettings = pageSettings(CONTENT_ORIGIN);
		const app = createTestApp(
			Layer.mergeAll(
				Layer.succeed(ServerSettings.Service, serverSettings),
				Layer.succeed(Operations.Service, await operationsForTests({ serverSettings })),
				identifiedBy(async (headers) => {
					const id = sessionTokenIn(headers);
					return id ? testMember({ id, name: "Viewer" }) : null;
				}),
				// Leaving a project checks that the session is still there.
				Layer.succeed(SessionAuthentication.Service, {
					authenticate: (headers) => {
						const id = sessionTokenIn(headers);
						return id
							? Effect.promise(() => signedIn(id))
							: Effect.fail(new SessionAuthentication.SessionInvalid());
					},
				}),
			),
		);
		const issued = await app.request(`/files/${page.id}/versions/1/page`, {
			headers: signedInWith(a.ed),
		});
		expect(issued.status).toBe(200);
		const { url } = (await issued.json()) as { url: string };
		const address = new URL(url);
		expect(address.origin).toBe(CONTENT_ORIGIN);
		const frame = await get(app, CONTENT_ORIGIN, address.pathname);
		expect(frame.status).toBe(200);
		expect(await frame.text()).not.toContain("private chart");

		const token = address.pathname.split("/").at(-1);
		const open = (viewer?: string) =>
			app.request("/pages/open", {
				method: "POST",
				headers: { "content-type": "application/json", ...(viewer && signedInWith(viewer)) },
				body: JSON.stringify({ token }),
			});
		expect((await open()).status).toBe(401);
		expect((await open(outsider)).status).toBe(404);
		expect((await open(a.erin)).status).toBe(404);
		expect(await (await open(a.vi)).json()).toEqual({
			title: "Chart",
			html: "<p>private chart</p>",
			url,
		});

		const leave = (viewer: string) =>
			app.request(`/projects/${a.project}/membership`, {
				method: "DELETE",
				headers: signedInWith(viewer),
			});
		expect((await leave(a.vi)).ok).toBe(true);
		expect((await open(a.vi)).status).toBe(404);
		expect((await leave(a.ed)).ok).toBe(true);
		expect((await open(a.quinn)).status).toBe(200);

		const removed = await app.request(`/files/${page.id}`, {
			method: "DELETE",
			headers: signedInWith(a.admin),
		});
		expect(removed.ok).toBe(true);
		expect((await open(a.quinn)).status).toBe(404);
	});
});
