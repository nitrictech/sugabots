import { afterEach, expect, test, vi } from "vitest";
import { signInWithBrowser } from "./mcp-sign-in.ts";

const { openExternal } = vi.hoisted(() => ({
	openExternal: vi.fn<(address: string) => Promise<void>>(),
}));
vi.mock("electron", () => ({
	app: { getVersion: () => "1.0.0" },
	shell: { openExternal },
}));

afterEach(() => vi.unstubAllGlobals());

test("uses the challenge scope, discovered grants, and loopback code to sign in", async () => {
	const origin = "http://127.0.0.1:3773";
	const server = `${origin}/mcp`;
	const metadata = `${origin}/resource-information`;
	const nativeFetch = globalThis.fetch;
	openExternal.mockImplementationOnce(async (address) => {
		const authorization = new URL(address);
		expect(authorization.pathname).toBe("/authorize");
		expect(authorization.searchParams.get("scope")).toBe("tools");
		const callback = new URL(authorization.searchParams.get("redirect_uri") ?? "");
		callback.searchParams.set("state", authorization.searchParams.get("state") ?? "");
		callback.searchParams.set("code", "code-from-browser");
		const response = await nativeFetch(callback);
		expect(response.ok).toBe(true);
		await response.body?.cancel();
	});
	const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
		const url = new URL(String(input));
		if (url.href === server) {
			expect(init?.method).toBe("POST");
			return new Response(null, {
				status: 401,
				headers: { "www-authenticate": `Bearer resource_metadata="${metadata}", scope="tools"` },
			});
		}
		if (url.href === metadata) {
			return Response.json({ resource: server, authorization_servers: [origin] });
		}
		switch (url.pathname) {
			case "/.well-known/oauth-authorization-server":
				return Response.json({
					issuer: origin,
					authorization_endpoint: `${origin}/authorize`,
					registration_endpoint: `${origin}/register`,
					token_endpoint: `${origin}/token`,
					response_types_supported: ["code"],
					grant_types_supported: ["authorization_code", "refresh_token"],
					code_challenge_methods_supported: ["S256"],
				});
			case "/register": {
				const registration: unknown = JSON.parse(String(init?.body));
				expect(registration).toMatchObject({
					grant_types: ["authorization_code", "refresh_token"],
					scope: "tools",
				});
				return Response.json({ ...(registration as object), client_id: "registered-client" });
			}
			case "/token": {
				const request = new URLSearchParams(String(init?.body));
				expect(request.get("code")).toBe("code-from-browser");
				expect(request.get("code_verifier")).toBeTruthy();
				return Response.json({ access_token: "issued-token", token_type: "Bearer" });
			}
			default:
				throw new Error(`Unexpected request to ${url.href}`);
		}
	});
	vi.stubGlobal("fetch", fetch);
	await expect(
		signInWithBrowser(new URL(server), new AbortController().signal),
	).resolves.toMatchObject({
		clientInformation: { client_id: "registered-client" },
		tokens: { access_token: "issued-token" },
	});
	expect(fetch.mock.calls.filter(([input]) => String(input) === server)).toHaveLength(1);
});
