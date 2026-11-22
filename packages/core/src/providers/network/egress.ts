export * as Egress from "./egress.ts";

import { lookup as nodeLookup } from "node:dns/promises";
import type { LookupFunction } from "node:net";
import { BlockList, isIP } from "node:net";
import { type DomainError, type UserText, userText } from "@sugabots/errors";
import { Config, Context, Effect, ErrorReporter, Layer, Schema, type Scope } from "effect";
import {
	Agent,
	type Dispatcher,
	type RequestInit as UndiciRequestInit,
	fetch as undiciFetch,
	WebSocket,
} from "undici";
import { ServerSettings } from "../../server-settings/server-settings.ts";
import { processLayer, Tier } from "../../tiers.ts";

/** The clients the API reaches the outside world with, each under this server's egress policy. */
export interface Interface {
	/** For model providers and model discovery: a client bound to one provider's base URL. */
	readonly providers: EgressHttpClients;
	/** Checks an address a workspace gives for a provider or connector, under the providers' policy. */
	readonly validateProviderUrl: (url: string) => Effect.Effect<void, EgressRefused>;
	readonly providerWebSocket: ProviderWebSocket;
	/**
	 * Unbound, under the providers' policy. A connector's sign-in goes wherever
	 * its authorization server says: its well-known documents, then often
	 * another host.
	 */
	readonly oauth: EgressHttpClient;
	/** Unbound, under its own policy, for the `web_fetch` tool: a page may be anywhere. */
	readonly webFetch: EgressHttpClient;
}

export class Service extends Context.Service<Service, Interface>()("@sugabots/core/Egress") {
	declare readonly [Tier]: "process";
}

/**
 * Reads the two policies: the addresses a workspace gives for its providers
 * and connectors may be plain HTTP or on a local network
 * outside production unless `ALLOW_UNSAFE_WORKSPACE_URLS` says otherwise, and
 * `web_fetch` may not unless `ALLOW_PRIVATE_WEB_FETCH_NETWORK` says it may.
 * The clients close when the layer does.
 */
export const make = Effect.gen(function* () {
	const serverSettings = yield* ServerSettings.Service;
	const allowUnsafeWorkspaceUrls = yield* unsafeWorkspaceUrls(!serverSettings.isProduction);
	const allowPrivateWebFetchNetwork = yield* Config.Boolean("ALLOW_PRIVATE_WEB_FETCH_NETWORK").pipe(
		Config.withDefault(false),
	);
	return {
		providers: yield* closedWithLayer(() =>
			createEgressHttpClients({ allowPrivateNetwork: allowUnsafeWorkspaceUrls }),
		),
		validateProviderUrl: createEgressUrlValidator({
			allowPrivateNetwork: allowUnsafeWorkspaceUrls,
		}),
		providerWebSocket: createProviderWebSocket({ allowPrivateNetwork: allowUnsafeWorkspaceUrls }),
		oauth: yield* closedWithLayer(() =>
			createEgressHttpClient({ allowPrivateNetwork: allowUnsafeWorkspaceUrls }),
		),
		webFetch: yield* closedWithLayer(() =>
			createEgressHttpClient({ allowPrivateNetwork: allowPrivateWebFetchNetwork }),
		),
	} satisfies Interface;
});

export const layer = processLayer(Layer.effect(Service, make));

/**
 * How the API reaches the outside world: `fetch`, with this server's
 * egress policy already applied. Every destination is resolved first and its
 * addresses checked against the server's network policy. The connection is
 * pinned to the addresses that passed, and redirects are never followed on the
 * caller's behalf, since each hop needs the same check.
 *
 * Two callers. The model SDKs and model discovery take a client bound to one
 * provider's base URL (`EgressHttpClients`); the `web_fetch` tool takes an
 * unbound one (`createEgressHttpClient`) because a page may be anywhere.
 */
export type EgressHttpClient = typeof fetch;
export type ClosableEgressHttpClient = EgressHttpClient & { close(): Promise<void> };

/** The service being called; a bound client goes nowhere but under its base URL. */
interface EgressEndpoint {
	baseUrl: string;
}

/** Hands out the client for one endpoint. */
export interface EgressHttpClients {
	for(endpoint: EgressEndpoint): EgressHttpClient;
}

/** The clients the process owns; closing them closes every held connection. */
export interface ClosableEgressHttpClients extends EgressHttpClients {
	close(): Promise<void>;
}

type ProviderWebSocket = (
	value: string,
	protocols: string[],
	headers: Readonly<Record<string, string>>,
) => Effect.Effect<WebSocket, EgressRefused, Scope.Scope>;

export function createProviderWebSocket({
	allowPrivateNetwork = false,
	lookup = resolveHostname,
	connect = (url, init) => new WebSocket(url, init),
}: Pick<EgressOptions, "allowPrivateNetwork" | "lookup"> & {
	connect?: (
		url: URL,
		init: { protocols: string[]; headers: Headers; dispatcher: Dispatcher },
	) => WebSocket;
} = {}): ProviderWebSocket {
	return (value, protocols, headers) =>
		Effect.acquireRelease(
			Effect.tryPromise({
				try: () => resolveEgressUrl(value, allowPrivateNetwork, lookup),
				catch: egressRefusal,
			}).pipe(
				Effect.flatMap(({ url, hostname, addresses }) =>
					Effect.acquireRelease(
						Effect.sync(() => pinnedDispatcher(hostname, addresses)),
						(dispatcher) => Effect.promise(() => dispatcher.destroy()),
					).pipe(
						Effect.map((dispatcher) => {
							url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
							return connect(url, { protocols, headers: new Headers(headers), dispatcher });
						}),
					),
				),
			),
			(socket) => Effect.sync(() => socket.close()),
		);
}

interface ResolvedAddress {
	address: string;
	family: 4 | 6;
}

export type EgressDispatch = (
	input: Parameters<EgressHttpClient>[0],
	init: Omit<RequestInit, "dispatcher"> & { dispatcher: Dispatcher },
) => Promise<Response>;

export interface EgressOptions {
	allowPrivateNetwork?: boolean;
	lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
	fetch?: EgressDispatch;
}

const MAX_DISPATCHERS = 100;

const blockedIpv4Addresses = new BlockList();
const blockedIpv6Addresses = new BlockList();
const linkLocalAddresses = new BlockList();

linkLocalAddresses.addSubnet("169.254.0.0", 16, "ipv4");
linkLocalAddresses.addSubnet("fe80::", 10, "ipv6");
// The same addresses written inside IPv6: IPv4-compatible, and NAT64's well-known prefix.
linkLocalAddresses.addSubnet("::a9fe:0", 112, "ipv6");
linkLocalAddresses.addSubnet("64:ff9b::a9fe:0", 112, "ipv6");
// Cloud metadata services outside link-local ranges: Alibaba Cloud's, and AWS's over IPv6.
linkLocalAddresses.addAddress("100.100.100.200", "ipv4");
linkLocalAddresses.addAddress("fd00:ec2::254", "ipv6");

for (const [address, prefix] of [
	["0.0.0.0", 8],
	["10.0.0.0", 8],
	["100.64.0.0", 10],
	["127.0.0.0", 8],
	["172.16.0.0", 12],
	["192.0.0.0", 24],
	["192.0.2.0", 24],
	["192.88.99.0", 24],
	["192.168.0.0", 16],
	["198.18.0.0", 15],
	["198.51.100.0", 24],
	["203.0.113.0", 24],
	["224.0.0.0", 4],
	["240.0.0.0", 4],
] as const) {
	blockedIpv4Addresses.addSubnet(address, prefix, "ipv4");
}

for (const [address, prefix] of [
	["::", 128],
	["::1", 128],
	["::ffff:0:0", 96],
	["64:ff9b::", 96],
	["64:ff9b:1::", 48],
	["100::", 64],
	["2001::", 23],
	["2001:2::", 48],
	["2001:10::", 28],
	["2001:db8::", 32],
	["2002::", 16],
	["3fff::", 20],
	["5f00::", 16],
	["fc00::", 7],
	["ff00::", 8],
] as const) {
	blockedIpv6Addresses.addSubnet(address, prefix, "ipv6");
}

/** One client, pooling a pinned dispatcher per destination, under one policy. */
export function createEgressHttpClient({
	allowPrivateNetwork = false,
	lookup = resolveHostname,
	fetch: dispatch = dispatchWithUndici,
}: EgressOptions = {}): ClosableEgressHttpClient {
	const dispatchers = new Map<string, Dispatcher>();

	const client = async (input: Parameters<EgressHttpClient>[0], init?: RequestInit) => {
		const { hostname, addresses } = await resolveEgressUrl(
			input instanceof Request ? input.url : input.toString(),
			allowPrivateNetwork,
			lookup,
		);
		// Sorted, because some DNS servers rotate the order of their answer on every lookup.
		const addressSet = addresses
			.map(({ address, family }) => `${family}:${address}`)
			.sort()
			.join(",");
		const key = `${hostname}\n${addressSet}`;
		let dispatcher = dispatchers.get(key);
		if (dispatcher) {
			dispatchers.delete(key);
			dispatchers.set(key, dispatcher);
		} else {
			dispatcher = pinnedDispatcher(hostname, addresses);
			dispatchers.set(key, dispatcher);
			if (dispatchers.size > MAX_DISPATCHERS) {
				const oldest = dispatchers.entries().next().value;
				if (oldest) {
					dispatchers.delete(oldest[0]);
					// Not awaited: closing waits for the responses it is still serving, and a
					// streamed response lasts as long as its reader keeps it open.
					void oldest[1].close();
				}
			}
		}
		const dispatchInit = {
			...init,
			redirect: "manual" as const,
			dispatcher,
		} as unknown as Parameters<EgressDispatch>[1];
		return asRuntimeResponse(await dispatch(input, dispatchInit));
	};

	return Object.assign(client as EgressHttpClient, {
		async close() {
			const closing = [...dispatchers.values()].map((dispatcher) => dispatcher.close());
			dispatchers.clear();
			await Promise.all(closing);
		},
	});
}

/**
 * One connection pool under the server's network policy, handed out
 * bound to the provider it was asked for. The policy is the server's
 * because it is a question about who runs it: a self-hosted install on a
 * trusted network may reach anything on it, a hosted one serving many workspaces
 * may not let one workspace's provider reach another's, or the host's own
 * services. What software answers at the address — Ollama, vLLM, a gateway —
 * says nothing about that, so no built-in provider is exempt.
 *
 * The binding is what makes the policy hold: the client goes to an SDK that
 * builds its own request paths, so a client refuses to leave the base URL of
 * the provider it was issued for.
 */
export function createEgressHttpClients(options: EgressOptions = {}): ClosableEgressHttpClients {
	const pool = createEgressHttpClient(options);

	return {
		for(endpoint) {
			return async (input, init) => {
				requireUrlUnderBase(
					input instanceof Request ? input.url : input.toString(),
					endpoint.baseUrl,
				);
				return pool(input, init);
			};
		},
		close: () => pool.close(),
	};
}

const egressRefusalSchema = Schema.Literals([
	"outsideBaseUrl",
	"unresolved",
	"invalidAddress",
	"privateNetwork",
	"linkLocal",
	"invalidUrl",
	"notHttp",
	"credentials",
	"fragment",
	"notHttps",
]);

/**
 * The network policy refused a request before it was sent. Its `userMessage`
 * is also fit for a model whose tool asked for the address.
 */
export class EgressRefused
	extends Schema.TaggedError<EgressRefused>()("EgressRefused", { reason: egressRefusalSchema })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `Egress refused: ${this.userMessage}`;
	}
	get userMessage() {
		return EGRESS_REFUSAL_USER_MESSAGES[this.reason];
	}
}

export function workspaceUrlRefusal(refusal: EgressRefused): UserText {
	if (refusal.reason !== "notHttps" && refusal.reason !== "privateNetwork")
		return refusal.userMessage;
	return userText`${refusal.userMessage} On a trusted self-hosted server, set ALLOW_UNSAFE_WORKSPACE_URLS=true in the server environment.`;
}

const EGRESS_REFUSAL_USER_MESSAGES: Record<typeof egressRefusalSchema.Type, UserText> = {
	outsideBaseUrl: userText`That address isn't under the configured address, so Sugabots won't send its credentials there. Use an address that starts with the configured address.`,
	unresolved: userText`Sugabots couldn't find a server with that name. Check the address is spelled correctly, and that the name can be looked up from wherever Sugabots runs.`,
	invalidAddress: userText`That server's name points to an address Sugabots can't connect to. Check the address, or the server's DNS records.`,
	privateNetwork: userText`That address is on a local or private network, which this server doesn't connect to, so other services on the network stay out of reach. Use a public address, or ask whoever runs Sugabots to allow local network addresses.`,
	linkLocal: userText`Sugabots blocks link-local and cloud metadata addresses. Use a LAN or public address.`,
	invalidUrl: userText`That isn't a complete web address. Check it starts with https:// and has no spaces.`,
	notHttp: userText`Sugabots only connects to web addresses. Use one that starts with https://.`,
	credentials: userText`That address has a username or password in it, which Sugabots won't send in an address. Remove them, and give the credential as an access token instead.`,
	fragment: userText`That address has a # part, which is never sent to the server. Remove the # and everything after it.`,
	notHttps: userText`That address uses plain HTTP, which this server doesn't connect to, so keys and messages aren't sent unencrypted. Use the server's https:// address, or ask whoever runs Sugabots to allow plain HTTP.`,
};

function requireUrlUnderBase(value: string, baseUrl: string) {
	const base = egressUrl(baseUrl, { allowHttp: true });
	const requested = egressUrl(value, { allowHttp: true });
	const path = base.pathname.endsWith("/") ? base.pathname : `${base.pathname}/`;
	if (
		requested.origin !== base.origin ||
		(requested.pathname !== base.pathname && !requested.pathname.startsWith(path))
	) {
		throw new EgressRefused({ reason: "outsideBaseUrl" });
	}
}

/**
 * Checks an address under the policy without sending anything to it. A lookup
 * that throws rather than answering is a hostname that did not resolve, so
 * every failure is a refusal.
 */
export function createEgressUrlValidator({
	allowPrivateNetwork = false,
	lookup = resolveHostname,
}: Pick<EgressOptions, "allowPrivateNetwork" | "lookup"> = {}): Interface["validateProviderUrl"] {
	return (url) =>
		Effect.tryPromise({
			try: () => resolveEgressUrl(url, allowPrivateNetwork, lookup),
			catch: egressRefusal,
		}).pipe(Effect.asVoid);
}

function egressRefusal(cause: unknown) {
	return cause instanceof EgressRefused ? cause : new EgressRefused({ reason: "unresolved" });
}

async function resolveEgressUrl(
	value: string,
	allowPrivateNetwork: boolean,
	lookup: NonNullable<EgressOptions["lookup"]>,
) {
	const url = egressUrl(value, { allowHttp: allowPrivateNetwork });
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	const addresses = await safeAddresses(hostname, allowPrivateNetwork, lookup);
	return { url, hostname, addresses };
}

async function safeAddresses(
	hostname: string,
	allowPrivateNetwork: boolean,
	lookup: NonNullable<EgressOptions["lookup"]>,
): Promise<ResolvedAddress[]> {
	const addressFamily = isIP(hostname);
	const addresses = addressFamily
		? [{ address: hostname, family: addressFamily }]
		: await lookup(hostname);
	if (addresses.length === 0) throw new EgressRefused({ reason: "unresolved" });
	return addresses.map(({ address, family }) => {
		if (isIP(address) !== family || (family !== 4 && family !== 6)) {
			throw new EgressRefused({ reason: "invalidAddress" });
		}
		if (isLinkLocalAddress(address, family)) throw new EgressRefused({ reason: "linkLocal" });
		if (!allowPrivateNetwork && isPrivateAddress(address, family)) {
			throw new EgressRefused({ reason: "privateNetwork" });
		}
		return { address, family };
	});
}

function isLinkLocalAddress(address: string, family: 4 | 6) {
	return linkLocalAddresses.check(address, family === 4 ? "ipv4" : "ipv6");
}

/** Whether `address`, an IP of `family`, is in a range reserved from public egress. */
export function isPrivateAddress(address: string, family: 4 | 6) {
	return (
		isLinkLocalAddress(address, family) ||
		(family === 4
			? blockedIpv4Addresses.check(address, "ipv4")
			: blockedIpv6Addresses.check(address, "ipv6"))
	);
}

function pinnedDispatcher(hostname: string, addresses: ResolvedAddress[]): Dispatcher {
	return new Agent({
		// undici 8 negotiates HTTP/2 by default, which multiplexes every
		// concurrent request to a provider over one long-lived session, so a
		// session undici fails to retire (nodejs/undici#6149) breaks every chat
		// on that provider. HTTP/1.1 keeps each request on its own connection.
		allowH2: false,
		connect: {
			servername: isIP(hostname) ? undefined : hostname,
			lookup: lookupPinnedTo(addresses),
		},
	});
}

/**
 * The `lookup` a connection resolves its host with, as Node's `net` calls it,
 * answering with `addresses`, the ones already checked against the private
 * ranges, whatever name is asked for: so a name that resolves elsewhere by the
 * time the connection is made is never connected to. A connection that wants
 * one address is handed them in turn.
 */
function lookupPinnedTo(addresses: readonly ResolvedAddress[]): LookupFunction {
	let nextAddress = 0;
	return (_requestedHostname, options, callback) => {
		if (options.all) {
			callback(null, [...addresses]);
			return;
		}
		const selected = addresses[nextAddress++ % addresses.length];
		if (!selected) {
			callback(new Error("Hostname did not resolve"), "", 0);
			return;
		}
		callback(null, selected.address, selected.family);
	};
}

/**
 * undici's `Response` is its own class, not the runtime's, so a caller that
 * asks `instanceof Response` (the AI SDK's OAuth client does, before reading
 * an error body) would decide it had been handed something else and read
 * nothing. The answer is re-homed onto the runtime's class, keeping the final
 * URL, which the page fetcher reads after a redirect.
 */
function asRuntimeResponse(
	answered: Pick<Response, "body" | "status" | "statusText" | "headers" | "url">,
): Response {
	if (answered instanceof Response) return answered;
	if (answered.status < 200 || answered.status > 599) return answered as Response;
	const response = new Response(answered.body, {
		status: answered.status,
		statusText: answered.statusText,
		headers: [...answered.headers.entries()],
	});
	Object.defineProperty(response, "url", { value: answered.url });
	return response;
}

async function dispatchWithUndici(
	input: Parameters<EgressHttpClient>[0],
	init: Omit<RequestInit, "dispatcher"> & { dispatcher: Dispatcher },
): Promise<Response> {
	if (input instanceof Request) {
		const { dispatcher, ...requestInit } = init;
		const request = new Request(input, requestInit);
		return undiciFetch(request.url, {
			dispatcher,
			cache: request.cache,
			credentials: request.credentials,
			integrity: request.integrity,
			keepalive: request.keepalive,
			mode: request.mode,
			redirect: "manual",
			referrer: request.referrer,
			referrerPolicy: request.referrerPolicy,
			body: request.body as UndiciRequestInit["body"],
			duplex: "half",
			headers: [...request.headers],
			method: request.method,
			signal: request.signal,
		}) as unknown as Response;
	}
	return undiciFetch(input, init as unknown as UndiciRequestInit) as unknown as Response;
}

function egressUrl(value: string, { allowHttp = false }: { allowHttp?: boolean } = {}): URL {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new EgressRefused({ reason: "invalidUrl" });
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new EgressRefused({ reason: "notHttp" });
	}
	if (url.username || url.password) throw new EgressRefused({ reason: "credentials" });
	if (url.hash) throw new EgressRefused({ reason: "fragment" });
	if (url.protocol === "http:" && !allowHttp) throw new EgressRefused({ reason: "notHttps" });
	return url;
}

async function resolveHostname(hostname: string) {
	return nodeLookup(hostname, { all: true, verbatim: true });
}

function closedWithLayer<A extends { close(): Promise<void> }>(create: () => A) {
	return Effect.acquireRelease(Effect.sync(create), (acquired) =>
		Effect.promise(() => acquired.close()),
	);
}

const UNSAFE_WORKSPACE_URLS = "ALLOW_UNSAFE_WORKSPACE_URLS";

/**
 * unsafeWorkspaceUrls reads whether workspaces may give plain-HTTP and
 * local-network addresses: `UNSAFE_WORKSPACE_URLS` if set, else `defaultValue`.
 */
function unsafeWorkspaceUrls(defaultValue: boolean) {
	return Config.withDefault(Config.Boolean(UNSAFE_WORKSPACE_URLS), defaultValue);
}
