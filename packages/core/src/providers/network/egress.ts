export * as Egress from "./egress.ts";

import { type DomainError, type UserText, userText } from "@sugabots/errors";
import { Clock, Config, Context, Effect, ErrorReporter, Layer, Schema, type Scope } from "effect";
import { ServerSettings } from "../../server-settings/server-settings.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { type IpAddress, ipAddressFamily, parseIpAddress } from "./ip-addresses.ts";

export { ipAddressFamily };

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
 * The ways out the runtime gives this server, as the host configures them.
 *
 * - `public` reaches public addresses only. The runtime enforces that on the
 *   address it actually connects to, after its own DNS lookup, which is what
 *   defeats DNS rebinding: workerd's `public` network service allows
 *   `public` addresses only, and Cloudflare refuses to connect a deployed
 *   Worker to private, loopback or link-local addresses.
 * - `trusted`, when the operator gives one, may also reach private networks:
 *   in standalone workerd a `network` service allowing `private` and `local`
 *   but denying link-local and cloud metadata addresses. It is used only where
 *   a setting allows private networks.
 *
 * The default, the runtime's `fetch` alone, is the public way out under
 * workerd; under Node, in tests, nothing but this module's own checks holds it.
 */
export interface OutboundInterface {
	readonly public: EgressHttpClient;
	readonly trusted?: EgressHttpClient | undefined;
}

export const Outbound = Context.Reference<OutboundInterface>("@sugabots/core/Egress/Outbound", {
	defaultValue: () => ({ public: (input, init) => fetch(input, init) }),
});

/**
 * Reads the two policies: the addresses a workspace gives for its providers
 * and connectors may be plain HTTP or on a local network
 * outside production unless `ALLOW_UNSAFE_WORKSPACE_URLS` says otherwise, and
 * `web_fetch` may not unless `ALLOW_PRIVATE_WEB_FETCH_NETWORK` says it may.
 * A policy that allows private networks sends through the trusted way out
 * when the host gives one, and through the public one otherwise, where a
 * private address then fails to connect.
 */
export const make = Effect.gen(function* () {
	const serverSettings = yield* ServerSettings.Service;
	const outbound = yield* Outbound;
	const allowUnsafeWorkspaceUrls = yield* unsafeWorkspaceUrls(!serverSettings.isProduction);
	const allowPrivateWebFetchNetwork = yield* Config.Boolean("ALLOW_PRIVATE_WEB_FETCH_NETWORK").pipe(
		Config.withDefault(false),
	);
	const lookup = dnsOverHttpsLookup(outbound.public, yield* Clock.Clock);
	const policy = (allowPrivateNetwork: boolean): EgressOptions => ({
		allowPrivateNetwork,
		lookup,
		fetch: allowPrivateNetwork ? (outbound.trusted ?? outbound.public) : outbound.public,
	});
	return {
		providers: createEgressHttpClients(policy(allowUnsafeWorkspaceUrls)),
		validateProviderUrl: createEgressUrlValidator(policy(allowUnsafeWorkspaceUrls)),
		providerWebSocket: createProviderWebSocket(policy(allowUnsafeWorkspaceUrls)),
		oauth: createEgressHttpClient(policy(allowUnsafeWorkspaceUrls)),
		webFetch: createEgressHttpClient(policy(allowPrivateWebFetchNetwork)),
	} satisfies Interface;
});

export const layer = processLayer(Layer.effect(Service, make));

/**
 * How the API reaches the outside world: `fetch`, with this server's egress
 * policy already applied. Every destination is checked before anything is
 * sent, and redirects are never followed on the caller's behalf, since each
 * hop needs the same check.
 *
 * Two callers. The model SDKs and model discovery take a client bound to one
 * provider's base URL (`EgressHttpClients`); the `web_fetch` tool takes an
 * unbound one (`createEgressHttpClient`) because a page may be anywhere.
 */
export type EgressHttpClient = (
	input: Request | string | URL,
	init?: RequestInit,
) => Promise<Response>;

/** The service being called; a bound client goes nowhere but under its base URL. */
interface EgressEndpoint {
	baseUrl: string;
}

/** Hands out the client for one endpoint. */
export interface EgressHttpClients {
	for(endpoint: EgressEndpoint): EgressHttpClient;
}

type ProviderWebSocket = (
	value: string,
	protocols: string[],
	headers: Readonly<Record<string, string>>,
) => Effect.Effect<WebSocket, EgressRefused, Scope.Scope>;

/** Sends a request that already passed the policy: the runtime's `fetch`, or a way out the host gave. */
export type EgressDispatch = (
	input: Request | string | URL,
	init: RequestInit,
) => Promise<Response>;

/** One answer of a DNS lookup. */
export interface ResolvedAddress {
	address: string;
	family: number;
}

export interface EgressOptions {
	/**
	 * Whether a destination may be on a private network. Link-local and cloud
	 * metadata addresses stay refused either way.
	 */
	allowPrivateNetwork?: boolean;
	/**
	 * Resolves a hostname before a request under the public policy, so a name
	 * pointing at a private address is refused with a reason instead of
	 * failing at the connection. Not used when private networks are allowed:
	 * names there may only resolve inside that network.
	 */
	lookup?: (hostname: string) => Promise<readonly ResolvedAddress[]>;
	fetch?: EgressDispatch;
}

/** One client under one policy. */
export function createEgressHttpClient({
	allowPrivateNetwork = false,
	lookup = dnsOverHttpsLookup(globalThis.fetch),
	fetch: dispatch = globalThis.fetch,
}: EgressOptions = {}): EgressHttpClient {
	return async (input, init) => {
		await checkEgressUrl(urlOf(input), allowPrivateNetwork, lookup);
		return dispatch(input, { ...init, redirect: "manual" }).catch(asRuntimeRefusal);
	};
}

/**
 * workerd refuses a connection its network service does not allow, checked
 * against the address its own lookup found, with this message and no error
 * code. The refusal is the policy's, so it reads as one.
 */
const RUNTIME_REFUSAL = /^Network connection failed: connecting to .* is not allowed$/;

function asRuntimeRefusal(error: unknown): never {
	if (error instanceof Error && RUNTIME_REFUSAL.test(error.message)) {
		throw new EgressRefused({ reason: "privateNetwork" });
	}
	throw error;
}

/**
 * One client under the server's network policy, handed out bound to the
 * provider it was asked for. The policy is the server's because it is a
 * question about who runs it: a self-hosted install on a trusted network may
 * reach anything on it, a hosted one serving many workspaces may not let one
 * workspace's provider reach another's, or the host's own services. What
 * software answers at the address — Ollama, vLLM, a gateway — says nothing
 * about that, so no built-in provider is exempt.
 *
 * The binding is what makes the policy hold: the client goes to an SDK that
 * builds its own request paths, so a client refuses to leave the base URL of
 * the provider it was issued for.
 */
export function createEgressHttpClients(options: EgressOptions = {}): EgressHttpClients {
	const client = createEgressHttpClient(options);
	return {
		for(endpoint) {
			return async (input, init) => {
				requireUrlUnderBase(urlOf(input), endpoint.baseUrl);
				return client(input, init);
			};
		},
	};
}

/**
 * Opens a WebSocket the way Workers do, as a `fetch` that asks to upgrade,
 * so it can carry the provider's headers and goes out the same way, under the
 * same checks, as the provider's other requests.
 */
export function createProviderWebSocket({
	allowPrivateNetwork = false,
	lookup = dnsOverHttpsLookup(globalThis.fetch),
	fetch: dispatch = globalThis.fetch,
}: EgressOptions = {}): ProviderWebSocket {
	return (value, protocols, headers) =>
		Effect.tryPromise({
			try: () => checkEgressUrl(value, allowPrivateNetwork, lookup),
			catch: egressRefusal,
		}).pipe(
			Effect.andThen(
				Effect.acquireRelease(
					Effect.tryPromise({
						try: () => upgradeToWebSocket(dispatch, value, protocols, headers),
						catch: (cause) => cause,
					}).pipe(
						Effect.catch((cause) =>
							cause instanceof EgressRefused ? Effect.fail(cause) : Effect.die(cause),
						),
					),
					(socket) => Effect.sync(() => socket.close()),
				),
			),
		);
}

async function upgradeToWebSocket(
	dispatch: EgressDispatch,
	url: string,
	protocols: string[],
	headers: Readonly<Record<string, string>>,
): Promise<WebSocket> {
	const upgrade = new Headers(headers);
	upgrade.set("Upgrade", "websocket");
	if (protocols.length > 0) upgrade.set("Sec-WebSocket-Protocol", protocols.join(", "));
	const response = await dispatch(url, { headers: upgrade, redirect: "manual" }).catch(
		asRuntimeRefusal,
	);
	const socket = (response as Response & { webSocket?: WorkersWebSocket | null }).webSocket;
	if (!socket) {
		await response.body?.cancel();
		throw new Error(`The server answered the WebSocket upgrade with HTTP ${response.status}`);
	}
	socket.accept();
	return socket;
}

/** A Workers WebSocket from an upgrade response, which is open once accepted. */
interface WorkersWebSocket extends WebSocket {
	accept(): void;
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

function urlOf(input: Request | string | URL) {
	return input instanceof Request ? input.url : input.toString();
}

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
	lookup = dnsOverHttpsLookup(globalThis.fetch),
}: Pick<EgressOptions, "allowPrivateNetwork" | "lookup"> = {}): Interface["validateProviderUrl"] {
	return (url) =>
		Effect.tryPromise({
			try: () => checkEgressUrl(url, allowPrivateNetwork, lookup),
			catch: egressRefusal,
		});
}

function egressRefusal(cause: unknown) {
	return cause instanceof EgressRefused ? cause : new EgressRefused({ reason: "unresolved" });
}

/**
 * Refuses an address the policy does not allow: by its form, by its IP when
 * it is one, and, under the public policy, by every address its name
 * resolves to now.
 */
async function checkEgressUrl(
	value: string,
	allowPrivateNetwork: boolean,
	lookup: NonNullable<EgressOptions["lookup"]>,
): Promise<void> {
	const url = egressUrl(value, { allowHttp: allowPrivateNetwork });
	const hostname = url.hostname.replace(/^\[|\]$/g, "");
	const literal = parseIpAddress(hostname);
	if (literal) {
		checkAddress(literal, allowPrivateNetwork);
		return;
	}
	if (allowPrivateNetwork) return;
	const answers = await lookup(hostname);
	if (answers.length === 0) throw new EgressRefused({ reason: "unresolved" });
	for (const { address, family } of answers) {
		const parsed = parseIpAddress(address);
		if (!parsed || parsed.family !== family) throw new EgressRefused({ reason: "invalidAddress" });
		checkAddress(parsed, allowPrivateNetwork);
	}
}

function checkAddress(address: IpAddress, allowPrivateNetwork: boolean) {
	if (isLinkLocal(address)) throw new EgressRefused({ reason: "linkLocal" });
	if (!allowPrivateNetwork && isReserved(address)) {
		throw new EgressRefused({ reason: "privateNetwork" });
	}
}

/** Link-local and cloud metadata addresses, which no policy reaches. */
const LINK_LOCAL_RANGES = [
	"169.254.0.0/16",
	"fe80::/10",
	// The same addresses written inside IPv6: IPv4-compatible, and NAT64's well-known prefix.
	"::a9fe:0/112",
	"64:ff9b::a9fe:0/112",
	// Cloud metadata services outside link-local ranges: Alibaba Cloud's, and AWS's over IPv6.
	"100.100.100.200/32",
	"fd00:ec2::254/128",
];

/** Ranges reserved from public egress: private, loopback, shared, documentation, multicast and the like. */
const RESERVED_RANGES = [
	"0.0.0.0/8",
	"10.0.0.0/8",
	"100.64.0.0/10",
	"127.0.0.0/8",
	"172.16.0.0/12",
	"192.0.0.0/24",
	"192.0.2.0/24",
	"192.88.99.0/24",
	"192.168.0.0/16",
	"198.18.0.0/15",
	"198.51.100.0/24",
	"203.0.113.0/24",
	"224.0.0.0/4",
	"240.0.0.0/4",
	"::/128",
	"::1/128",
	"::ffff:0:0/96",
	"64:ff9b::/96",
	"64:ff9b:1::/48",
	"100::/64",
	"2001::/23",
	"2001:2::/48",
	"2001:10::/28",
	"2001:db8::/32",
	"2002::/16",
	"3fff::/20",
	"5f00::/16",
	"fc00::/7",
	"ff00::/8",
];

const linkLocalRanges = LINK_LOCAL_RANGES.map(parseRange);
const reservedRanges = RESERVED_RANGES.map(parseRange);

function parseRange(cidr: string) {
	const [address = "", prefix = ""] = cidr.split("/");
	const parsed = parseIpAddress(address);
	if (!parsed) throw new Error(`Not an IP range: ${cidr}`);
	const bits = parsed.family === 4 ? 32n : 128n;
	const mask = ((1n << bits) - 1n) ^ ((1n << (bits - BigInt(prefix))) - 1n);
	return { family: parsed.family, mask, network: parsed.value & mask };
}

const IPV4_MAPPED_PREFIX = 0xffffn << 32n;

/** Matches an IPv4-mapped IPv6 address ("::ffff:a.b.c.d") against IPv4 ranges too, as it connects there. */
function inRanges(address: IpAddress, ranges: ReturnType<typeof parseRange>[]) {
	const mapped =
		address.family === 6 && address.value >> 32n === IPV4_MAPPED_PREFIX >> 32n
			? { family: 4, value: address.value & 0xffffffffn }
			: undefined;
	return ranges.some((range) =>
		[address, mapped].some(
			(candidate) =>
				candidate?.family === range.family && (candidate.value & range.mask) === range.network,
		),
	);
}

function isLinkLocal(address: IpAddress) {
	return inRanges(address, linkLocalRanges);
}

function isReserved(address: IpAddress) {
	return isLinkLocal(address) || inRanges(address, reservedRanges);
}

/** Whether `address`, an IP of `family`, is in a range reserved from public egress. */
export function isPrivateAddress(address: string, family: 4 | 6) {
	const parsed = parseIpAddress(address);
	return parsed?.family === family && isReserved(parsed);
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

/** Cloudflare's public resolver, answering DNS queries as JSON over HTTPS. */
const DNS_OVER_HTTPS_URL = "https://cloudflare-dns.com/dns-query";
const DNS_RECORD_TYPES = [
	{ type: 1, family: 4, name: "A" },
	{ type: 28, family: 6, name: "AAAA" },
] as const;
/** How long an answer is kept, within the record's own TTL: long enough to spare most requests a lookup. */
const DNS_CACHE_TTL_MIN_SECONDS = 30;
const DNS_CACHE_TTL_MAX_SECONDS = 300;
const DNS_CACHE_MAX_NAMES = 1_000;
const DNS_TIMEOUT_MILLISECONDS = 5_000;

const dnsAnswerSchema = Schema.Struct({
	Status: Schema.Number,
	Answer: Schema.optional(
		Schema.Array(Schema.Struct({ type: Schema.Number, TTL: Schema.Number, data: Schema.String })),
	),
});
const decodeDnsAnswer = Schema.decodeUnknownSync(dnsAnswerSchema);

/**
 * Looks a name up over DNS-over-HTTPS, which works wherever `fetch` does:
 * Workers have no other resolver. The answer is advisory, for a refusal with
 * a reason: the runtime resolves the name again when it connects and holds
 * that address to its own policy. Answers are kept for their TTL, clamped,
 * so a busy provider is not looked up on every request.
 */
export function dnsOverHttpsLookup(dispatch: EgressDispatch, clock = Effect.runSync(Clock.Clock)) {
	const cache = new Map<string, { addresses: ResolvedAddress[]; expiresAt: number }>();
	return async (hostname: string): Promise<ResolvedAddress[]> => {
		const cached = cache.get(hostname);
		if (cached && cached.expiresAt > clock.currentTimeMillisUnsafe()) return cached.addresses;
		const answers = await Promise.all(
			DNS_RECORD_TYPES.map(async (record) => {
				const query = new URL(DNS_OVER_HTTPS_URL);
				query.searchParams.set("name", hostname);
				query.searchParams.set("type", record.name);
				const response = await dispatch(query, {
					headers: { accept: "application/dns-json" },
					signal: AbortSignal.timeout(DNS_TIMEOUT_MILLISECONDS),
				});
				if (!response.ok) throw new Error(`DNS-over-HTTPS answered HTTP ${response.status}`);
				const answer = decodeDnsAnswer(await response.json());
				// CNAMEs come back in the same answer as the records they lead to, so only the address records count.
				return (answer.Answer ?? [])
					.filter((entry) => entry.type === record.type)
					.map((entry) => ({ address: entry.data, family: record.family, ttl: entry.TTL }));
			}),
		);
		const records = answers.flat();
		const addresses = records.map(({ address, family }) => ({ address, family }));
		const ttlSeconds = Math.min(
			DNS_CACHE_TTL_MAX_SECONDS,
			Math.max(DNS_CACHE_TTL_MIN_SECONDS, Math.min(...records.map(({ ttl }) => ttl))),
		);
		if (addresses.length > 0) {
			if (cache.size >= DNS_CACHE_MAX_NAMES) cache.delete(cache.keys().next().value ?? "");
			cache.set(hostname, {
				addresses,
				expiresAt: clock.currentTimeMillisUnsafe() + ttlSeconds * 1_000,
			});
		}
		return addresses;
	};
}

const UNSAFE_WORKSPACE_URLS = "ALLOW_UNSAFE_WORKSPACE_URLS";

/**
 * unsafeWorkspaceUrls reads whether workspaces may give plain-HTTP and
 * local-network addresses: `UNSAFE_WORKSPACE_URLS` if set, else `defaultValue`.
 */
function unsafeWorkspaceUrls(defaultValue: boolean) {
	return Config.withDefault(Config.Boolean(UNSAFE_WORKSPACE_URLS), defaultValue);
}
