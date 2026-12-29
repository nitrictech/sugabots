import { Effect, Redacted } from "effect";
import { Agent } from "undici";
import { expect, it, onTestFinished, vi } from "vitest";
import { Ids } from "../../ids/ids.ts";
import {
	createEgressHttpClients,
	createEgressUrlValidator,
	type EgressDispatch,
	EgressRefused,
} from "../../providers/network/egress.ts";
import { Computers } from "../computers.ts";
import { fromE2b } from "./e2b.ts";
import { fromOpenSandbox } from "./opensandbox.ts";

const baseUrl = "https://provider.example";
const computerUrl = "https://computer.example";
const privateHostname = "private.example";

const access = {
	apiKey: Redacted.make("test-key"),
	size: { cpuCount: 2, memoryGiB: 4 },
	networkMode: "allowed-hosts-only",
} as const;

function network(dispatch: EgressDispatch) {
	const lookup = vi.fn(async (hostname: string) => [
		{ address: hostname === privateHostname ? "10.0.0.2" : "93.184.216.34", family: 4 },
	]);
	const providers = createEgressHttpClients({ lookup, fetch: dispatch });
	onTestFinished(() => providers.close());
	return {
		lookup,
		providers,
		validateProviderUrl: createEgressUrlValidator({ lookup }),
	};
}

const requestedUrl = (input: Parameters<EgressDispatch>[0]) =>
	new URL(input instanceof Request ? input.url : input.toString());

it("resumes and uploads to OpenSandbox through egress, and checks the desktop address from the provider", async () => {
	let state = "Paused";
	let hasVault = true;
	const dispatch = vi.fn<EgressDispatch>(async (input, init) => {
		const url = requestedUrl(input);
		if (url.origin === computerUrl && url.pathname === "/ping") return new Response("ok");
		if (url.origin === computerUrl && url.pathname === "/credential-vault") {
			const deleting = (init.method ?? (input instanceof Request && input.method)) === "DELETE";
			if (!hasVault) return new Response(null, { status: deleting ? 412 : 404 });
			if (deleting) {
				hasVault = false;
				return new Response(null, { status: 204 });
			}
			return Response.json({
				revision: 1,
				credentials: [{ name: "credential-0", sourceType: "inline", revision: 1 }],
				bindings: [],
			});
		}
		if (url.origin === computerUrl && url.pathname === "/policy")
			return Response.json({ policy: { defaultAction: "deny", egress: [] } });
		if (url.origin === computerUrl && url.pathname === "/files/upload") return new Response(null);
		if (url.origin !== baseUrl) throw new Error(`Unexpected address ${url}`);
		if (url.pathname === "/v1/sandboxes/desktop") {
			return Response.json({ id: "desktop", status: { state }, createdAt: "2026-01-01T00:00:00Z" });
		}
		if (url.pathname === "/v1/sandboxes/desktop/resume") {
			state = "Running";
			return new Response(null, { status: 204 });
		}
		if (url.pathname === "/v1/sandboxes/desktop/endpoints/5900") {
			return Response.json({ endpoint: privateHostname, headers: {} });
		}
		if (url.pathname.startsWith("/v1/sandboxes/desktop/endpoints/")) {
			return Response.json({ endpoint: new URL(computerUrl).host, headers: {} });
		}
		throw new Error(`Unexpected address ${url}`);
	});
	const egress = network(dispatch);
	const provider = fromOpenSandbox(
		{ ...access, provider: "opensandbox", baseUrl, image: "debian" },
		await Effect.runPromise(Ids.make),
		egress,
	);
	const { computer, resumed } = await Effect.runPromise(
		provider.open(Computers.ComputerId("desktop")),
	);
	await Effect.runPromise(computer.setNetwork({ kind: "allowed-hosts-only", hosts: [] }));
	expect(hasVault).toBe(false);
	// OpenSandbox also refuses a deletion when the computer has no credential proxy.
	await Effect.runPromise(computer.setNetwork({ kind: "allowed-hosts-only", hosts: [] }));
	await Effect.runPromise(computer.uploadFile("/tmp/notes.txt", new TextEncoder().encode("notes")));
	const refusal = new EgressRefused({ reason: "privateNetwork" });
	await expect(Effect.runPromise(computer.endpoint(5900))).rejects.toMatchObject({
		userMessage: expect.stringContaining(
			`${refusal.userMessage} On a trusted self-hosted server, set ALLOW_UNSAFE_WORKSPACE_URLS=true`,
		),
	});
	expect(egress.lookup).toHaveBeenCalledWith(privateHostname);
	expect(resumed).toBe(true);
	expect(dispatch.mock.calls.map(([request]) => requestedUrl(request).href)).toEqual(
		expect.arrayContaining([
			`${baseUrl}/v1/sandboxes/desktop/resume`,
			`${computerUrl}/files/upload`,
		]),
	);
	expect(
		dispatch.mock.calls.every(
			([, init]) => init.dispatcher instanceof Agent && init.redirect === "manual",
		),
	).toBe(true);
});

it("tells a self-hosting operator how to allow E2B Embed's local address", async () => {
	const egress = network(vi.fn<EgressDispatch>());
	const provider = fromE2b(
		{
			...access,
			provider: "e2b",
			template: "base",
			image: "debian",
			endpoints: { apiUrl: `https://${privateHostname}`, sandboxUrl: computerUrl },
		},
		await Effect.runPromise(Ids.make),
		egress,
	);

	await expect(Effect.runPromise(provider.check)).rejects.toMatchObject({
		userMessage: expect.stringContaining("ALLOW_UNSAFE_WORKSPACE_URLS=true"),
	});
	expect(egress.lookup).toHaveBeenCalledWith(privateHostname);
});

it("tells a self-hosting operator how to allow the computer provider's local address", async () => {
	const dispatch = vi.fn<EgressDispatch>();
	const egress = network(dispatch);
	const provider = fromOpenSandbox(
		{ ...access, provider: "opensandbox", baseUrl: "http://localhost:8090", image: "debian" },
		await Effect.runPromise(Ids.make),
		egress,
	);

	await expect(Effect.runPromise(provider.check)).rejects.toMatchObject({
		userMessage: expect.stringContaining("ALLOW_UNSAFE_WORKSPACE_URLS=true"),
	});
	expect(dispatch).not.toHaveBeenCalled();
});
