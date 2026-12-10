import { afterEach, expect, test, vi } from "vitest";
import { loopbackFetch } from "./loopback.ts";

afterEach(() => vi.unstubAllGlobals());

test("follows loopback redirects and preserves a POST across a 307", async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: "/mcp" } }))
		.mockResolvedValueOnce(new Response("tools"));
	vi.stubGlobal("fetch", fetch);
	const response = await loopbackFetch()("http://127.0.0.1:3773/start", {
		method: "POST",
		body: "request",
	});
	await expect(response.text()).resolves.toBe("tools");
	expect(fetch).toHaveBeenNthCalledWith(
		2,
		new URL("http://127.0.0.1:3773/mcp"),
		expect.objectContaining({ method: "POST", body: "request", redirect: "manual" }),
	);
});

test("checks each redirect before fetching it", async () => {
	const fetch = vi
		.fn<typeof globalThis.fetch>()
		.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/next" } }))
		.mockResolvedValueOnce(
			new Response(null, { status: 302, headers: { location: "http://outside.invalid/mcp" } }),
		);
	vi.stubGlobal("fetch", fetch);
	await expect(loopbackFetch()("http://localhost:3773/start")).rejects.toThrow(
		"Refused to reach outside.invalid",
	);
	expect(fetch).toHaveBeenCalledTimes(2);
	expect(fetch).toHaveBeenNthCalledWith(
		2,
		new URL("http://localhost:3773/next"),
		expect.anything(),
	);
});

test("refuses an initial URL off this computer before fetching it", async () => {
	const fetch = vi.fn<typeof globalThis.fetch>();
	vi.stubGlobal("fetch", fetch);
	await expect(loopbackFetch()("http://localhost.outside.invalid/mcp")).rejects.toThrow(
		"Refused to reach localhost.outside.invalid",
	);
	expect(fetch).not.toHaveBeenCalled();
});
