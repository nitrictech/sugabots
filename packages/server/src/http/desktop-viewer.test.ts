import { sessionsFromCookies } from "@sugabots/core/authentication/testing";
import { Operations } from "@sugabots/core/operations/registry";
import { Egress } from "@sugabots/core/providers/network/egress";
import { unimplemented } from "@sugabots/core/testing";
import { Layer, ManagedRuntime } from "effect";
import { afterAll, describe, expect, it } from "vitest";
import {
	BASE_URL,
	identifiedBy,
	serverSettingsWithWebAppAt,
	WEB_ORIGIN,
} from "./app.test-support.ts";
import { upgradeDesktopViewer } from "./desktop-viewer.ts";

/**
 * The desktop viewer's address, refused before it opens any desktop. Relaying
 * a socket needs workerd's `WebSocketPair`, so that runs on workerd, in
 * `packages/server/test/desktop`.
 */
describe("the desktop viewer's WebSocket, refused before any desktop is opened", () => {
	const runtime = ManagedRuntime.make(
		Layer.mergeAll(
			identifiedBy(async (headers) =>
				headers.get("cookie") === "session=good"
					? {
							id: "0199a3a0-0000-7000-8000-0000000000ff",
							email: "sam@example.com",
							name: "Sam",
							image: null,
						}
					: null,
			),
			sessionsFromCookies,
			unimplemented(Operations.LongRunning),
			unimplemented(Egress.Service),
			serverSettingsWithWebAppAt(WEB_ORIGIN),
		),
	);
	afterAll(() => runtime.dispose());

	const PATH =
		"/api/chats/0199a3a0-0000-7000-8000-000000000001/bots/0199a3a0-0000-7000-8000-000000000002/desktop";
	const answer = async (path: string, init?: RequestInit) =>
		upgradeDesktopViewer(new Request(`${BASE_URL}${path}`, init), await runtime.context());

	it("refuses a page on another origin, cookie or not", async () => {
		const response = await answer(PATH, {
			headers: { origin: "https://elsewhere.example", cookie: "session=good" },
		});

		expect(response?.status).toBe(403);
	});

	it("refuses somebody who isn't signed in", async () => {
		const response = await answer(PATH, { headers: { origin: WEB_ORIGIN } });

		expect(response?.status).toBe(401);
	});

	it("asks a member who opens it without a WebSocket to open it as one", async () => {
		const response = await answer(PATH, {
			headers: { origin: WEB_ORIGIN, cookie: "session=good" },
		});

		expect(response?.status).toBe(426);
	});

	it("leaves every other request to the router", async () => {
		expect(await answer("/api/chats/0199a3a0-0000-7000-8000-000000000001")).toBeUndefined();
		expect(await answer(PATH, { method: "POST" })).toBeUndefined();
	});
});
