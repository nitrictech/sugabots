import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
	createEgressHttpClient,
	createEgressHttpClients,
	createProviderWebSocket,
	dnsOverHttpsLookup,
	type EgressDispatch,
	EgressRefused,
	isPrivateAddress,
} from "./egress.ts";

const publicDns = async () => [{ address: "93.184.216.34", family: 4 }];

describe("provider http client", () => {
	it("resolves the destination and disables redirects", async () => {
		const lookup = vi.fn(publicDns);
		const dispatch = vi.fn<EgressDispatch>(async () => new Response(null, { status: 302 }));
		const client = createEgressHttpClient({ lookup, fetch: dispatch });

		await expect(client("https://models.example/v1/models")).resolves.toHaveProperty("status", 302);
		expect(lookup).toHaveBeenCalledWith("models.example");
		expect(dispatch).toHaveBeenCalledWith(
			"https://models.example/v1/models",
			expect.objectContaining({ redirect: "manual" }),
		);
	});

	it.each([
		["loopback IPv4", "127.0.0.1", 4],
		["private IPv4", "10.20.30.40", 4],
		["reserved IPv4", "192.0.2.1", 4],
		["multicast IPv4", "224.0.0.1", 4],
		["loopback IPv6", "::1", 6],
		["private IPv6", "fd00::1", 6],
		["reserved IPv6", "2001:db8::1", 6],
		["multicast IPv6", "ff02::1", 6],
		["IPv4-mapped loopback", "::ffff:127.0.0.1", 6],
	])("rejects %s after DNS resolution", async (_label, address, family) => {
		const dispatch = vi.fn<EgressDispatch>();
		const client = createEgressHttpClient({
			lookup: async () => [{ address, family }],
			fetch: dispatch,
		});

		await expect(client("https://models.example")).rejects.toThrow("local or private network");
		expect(dispatch).not.toHaveBeenCalled();
	});

	it.each([
		["loopback IPv4", "https://127.0.0.1/"],
		["loopback IPv4 in another notation", "https://0x7f.1/"],
		["IPv4-mapped IPv6", "https://[::ffff:7f00:1]/"],
		["unspecified IPv6", "https://[::]/"],
		["unique local IPv6", "https://[fd12:3456::1]/"],
	])("rejects a %s literal without looking it up", async (_label, url) => {
		const lookup = vi.fn(publicDns);
		const dispatch = vi.fn<EgressDispatch>();
		const client = createEgressHttpClient({ lookup, fetch: dispatch });

		await expect(client(url)).rejects.toThrow("local or private network");
		expect(lookup).not.toHaveBeenCalled();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it.each([
		["IPv4", "169.254.1.2"],
		["IPv6", "[febf::1]"],
		["IPv4-mapped IPv6", "[::ffff:169.254.1.2]"],
		["IPv4-compatible IPv6", "[::a9fe:a9fe]"],
		["NAT64 IPv6", "[64:ff9b::a9fe:a9fe]"],
		["Alibaba Cloud metadata", "100.100.100.200"],
		["AWS IPv6 metadata", "[fd00:ec2::254]"],
	])(
		"refuses link-local and cloud metadata %s literals when local access is allowed",
		async (_label, host) => {
			const dispatch = vi.fn<EgressDispatch>(async () => new Response("ok"));
			const target = `http://${host}`;
			const clients = createEgressHttpClients({ allowPrivateNetwork: true, fetch: dispatch });

			await expect(clients.for({ baseUrl: target })(target)).rejects.toMatchObject({
				userMessage: new EgressRefused({ reason: "linkLocal" }).userMessage,
			});
			expect(dispatch).not.toHaveBeenCalled();
		},
	);

	it("rejects a hostname when any resolved address is unsafe", async () => {
		const client = createEgressHttpClient({
			lookup: async () => [
				{ address: "93.184.216.34", family: 4 },
				{ address: "127.0.0.1", family: 4 },
			],
			fetch: vi.fn<EgressDispatch>(),
		});

		await expect(client("https://models.example")).rejects.toThrow("local or private network");
	});

	it.each([
		["no address", []],
		["an address of the wrong family", [{ address: "::1", family: 4 }]],
		["something not an address", [{ address: "models.example", family: 4 }]],
	])("rejects a hostname that resolves to %s", async (_label, answers) => {
		const dispatch = vi.fn<EgressDispatch>();
		const client = createEgressHttpClient({ lookup: async () => answers, fetch: dispatch });

		await expect(client("https://models.example")).rejects.toBeInstanceOf(EgressRefused);
		expect(dispatch).not.toHaveBeenCalled();
	});

	it.each([
		["plain HTTP", "http://models.example"],
		["credentials", "https://user:secret@models.example"],
		["fragment", "https://models.example/v1#internal"],
		["another scheme", "ftp://models.example"],
	])("rejects %s by default", async (_label, url) => {
		const dispatch = vi.fn<EgressDispatch>();
		const client = createEgressHttpClient({ lookup: publicDns, fetch: dispatch });
		await expect(client(url)).rejects.toThrow();
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("sends a private network's names unresolved, for its own network to resolve, when local access is allowed", async () => {
		const lookup = vi.fn(publicDns);
		const dispatch = vi.fn<EgressDispatch>(async () => new Response("ok"));
		const client = createEgressHttpClient({ allowPrivateNetwork: true, lookup, fetch: dispatch });

		await client("http://ollama:11434/v1");
		expect(dispatch).toHaveBeenCalledOnce();
		expect(lookup).not.toHaveBeenCalled();
	});

	it("reads workerd's refusal to connect, made against the address it resolved itself, as the policy's", async () => {
		const client = createEgressHttpClient({
			lookup: publicDns,
			fetch: async () => {
				throw new Error("Network connection failed: connecting to 10.1.2.3:443 is not allowed");
			},
		});

		await expect(client("https://rebinding.example/")).rejects.toMatchObject({
			_tag: "EgressRefused",
			reason: "privateNetwork",
		});
	});

	it("passes other network failures through", async () => {
		const lost = new Error("Network connection lost.");
		const client = createEgressHttpClient({
			lookup: publicDns,
			fetch: async () => {
				throw lost;
			},
		});

		await expect(client("https://models.example/")).rejects.toBe(lost);
	});

	it("checks the URL of a Request it is handed", async () => {
		const dispatch = vi.fn<EgressDispatch>();
		const client = createEgressHttpClient({ lookup: publicDns, fetch: dispatch });

		await expect(client(new Request("https://127.0.0.1/token"))).rejects.toThrow(
			"local or private network",
		);
		expect(dispatch).not.toHaveBeenCalled();
	});
});

describe("provider http clients", () => {
	const local = { baseUrl: "http://127.0.0.1:11434/v1" };
	const remote = { baseUrl: "https://models.example/v1" };

	it("reaches a private address when the server allows it", async () => {
		const dispatch = vi.fn<EgressDispatch>(async () => new Response("ok"));
		const clients = createEgressHttpClients({
			allowPrivateNetwork: true,
			lookup: publicDns,
			fetch: dispatch,
		});

		await clients.for(local)("http://127.0.0.1:11434/v1/models");

		expect(dispatch).toHaveBeenCalledOnce();
	});

	it("holds every provider to the public-address policy when it does not", async () => {
		const dispatch = vi.fn<EgressDispatch>();
		const clients = createEgressHttpClients({
			lookup: async () => [{ address: "127.0.0.1", family: 4 }],
			fetch: dispatch,
		});

		await expect(clients.for(local)("http://127.0.0.1:11434/v1/models")).rejects.toThrow();
		await expect(clients.for(remote)("https://models.example/v1/models")).rejects.toThrow(
			"local or private network",
		);
		expect(dispatch).not.toHaveBeenCalled();
	});

	it.each([
		["another origin", "http://169.254.169.254/latest/meta-data"],
		["a sibling path", "http://127.0.0.1:11434/v1x/models"],
		["a path above the base", "http://127.0.0.1:11434/admin"],
	])("refuses to leave the provider's base URL for %s", async (_label, url) => {
		const dispatch = vi.fn<EgressDispatch>();
		const clients = createEgressHttpClients({
			allowPrivateNetwork: true,
			lookup: publicDns,
			fetch: dispatch,
		});

		await expect(clients.for(local)(url)).rejects.toThrow("isn't under the configured address");
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("allows the paths a provider SDK builds under the base URL", async () => {
		const dispatch = vi.fn<EgressDispatch>(async () => new Response("ok"));
		const clients = createEgressHttpClients({ lookup: publicDns, fetch: dispatch });

		await clients.for(remote)("https://models.example/v1/chat/completions");
		await clients.for(remote)("https://models.example/v1");

		expect(dispatch).toHaveBeenCalledTimes(2);
	});
});

describe("DNS-over-HTTPS lookup", () => {
	function resolver(answers: Record<string, unknown>) {
		return vi.fn<EgressDispatch>(async (input) => {
			const type = new URL(input.toString()).searchParams.get("type") ?? "";
			return Response.json(answers[type] ?? { Status: 0 });
		});
	}

	it("answers with the A and AAAA records, skipping the CNAMEs that led to them", async () => {
		const dispatch = resolver({
			A: {
				Status: 0,
				Answer: [
					{ type: 5, TTL: 60, data: "edge.models.example." },
					{ type: 1, TTL: 60, data: "93.184.216.34" },
				],
			},
			AAAA: { Status: 0, Answer: [{ type: 28, TTL: 60, data: "2606:2800:220:1::1" }] },
		});

		await expect(dnsOverHttpsLookup(dispatch)("models.example")).resolves.toEqual([
			{ address: "93.184.216.34", family: 4 },
			{ address: "2606:2800:220:1::1", family: 6 },
		]);
	});

	it("keeps an answer for its TTL, so a busy provider isn't looked up on every request", async () => {
		const dispatch = resolver({
			A: { Status: 0, Answer: [{ type: 1, TTL: 60, data: "93.184.216.34" }] },
		});
		const lookup = dnsOverHttpsLookup(dispatch);

		await lookup("models.example");
		await lookup("models.example");

		expect(dispatch).toHaveBeenCalledTimes(2);
	});

	it("is a refusal, before anything is sent, when the resolver can't be reached", async () => {
		const dispatch = vi.fn<EgressDispatch>(async (input) => {
			if (input.toString().startsWith("https://cloudflare-dns.com/")) {
				return new Response(null, { status: 503 });
			}
			return new Response("ok");
		});
		const client = createEgressHttpClient({
			lookup: dnsOverHttpsLookup(dispatch),
			fetch: dispatch,
		});

		await expect(client("https://models.example/")).rejects.toThrow();
		expect(dispatch).not.toHaveBeenCalledWith("https://models.example/", expect.anything());
	});
});

describe("provider WebSocket", () => {
	it("refuses a desktop before connecting when its address resolves to a private network", async () => {
		const lookup = vi.fn(async () => [{ address: "10.0.0.2", family: 4 }]);
		const dispatch = vi.fn<EgressDispatch>();
		const open = createProviderWebSocket({ lookup, fetch: dispatch });

		await expect(
			Effect.runPromise(Effect.scoped(open("https://desktop.example", ["binary"], {}))),
		).rejects.toMatchObject({
			userMessage: new EgressRefused({ reason: "privateNetwork" }).userMessage,
		});
		expect(lookup).toHaveBeenCalledExactlyOnceWith("desktop.example");
		expect(dispatch).not.toHaveBeenCalled();
	});

	it("asks to upgrade with the provider's headers, accepts the socket, and closes it with its scope", async () => {
		const socket = { accept: vi.fn(), close: vi.fn() };
		const dispatch = vi.fn<EgressDispatch>(async () =>
			Object.assign(new Response(null), { webSocket: socket }),
		);
		const open = createProviderWebSocket({ lookup: publicDns, fetch: dispatch });

		const opened = await Effect.runPromise(
			Effect.scoped(open("https://desktop.example/vnc", ["binary"], { "x-access-token": "t" })),
		);

		expect(opened).toBe(socket);
		expect(socket.accept).toHaveBeenCalledOnce();
		expect(socket.close).toHaveBeenCalledOnce();
		const headers = new Headers(dispatch.mock.calls[0]?.[1].headers);
		expect(Object.fromEntries(headers)).toEqual({
			upgrade: "websocket",
			"sec-websocket-protocol": "binary",
			"x-access-token": "t",
		});
	});
});

it.each([
	["127.0.0.1", 4, true],
	["93.184.216.34", 4, false],
	["2606:2800:220:1::1", 6, false],
	["fd00::1", 6, true],
	["::ffff:10.0.0.1", 6, true],
	["10.0.0.1", 6, false],
] as const)("says whether %s (IPv%i) is private", (address, family, expected) => {
	expect(isPrivateAddress(address, family)).toBe(expected);
});
