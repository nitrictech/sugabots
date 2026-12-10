import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { constants as httpStatus } from "node:http2";
import type { AddressInfo } from "node:net";
import {
	type OAuthClientProvider,
	type OAuthDiscoveryState,
	UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { Schema } from "effect";
import { app, shell } from "electron";
import { isLoopbackUrl, loopbackFetch } from "./loopback.ts";
import { untilAborted } from "./until-aborted.ts";

/** How long a whole sign-in may take, from registering the app to exchanging the code, before its port closes. */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

const CALLBACK_PATH = "/callback";

const LOOPBACK_ADDRESS = "127.0.0.1";

/**
 * A provider that signs nobody in still needs a redirect URL, since `auth()`
 * takes a provider without one for a client-credentials client.
 */
const NO_REDIRECT_URL = `http://${LOOPBACK_ADDRESS}${CALLBACK_PATH}`;

const SIGN_IN_AGAIN = "Sign in again on the app's This computer page.";

const StoredClientInformation = Schema.Struct({
	client_id: Schema.String,
	client_secret: Schema.optional(Schema.String),
	client_id_issued_at: Schema.optional(Schema.Finite),
	client_secret_expires_at: Schema.optional(Schema.Finite),
	issuer: Schema.optional(Schema.String),
});

const StoredTokens = Schema.Struct({
	access_token: Schema.String,
	token_type: Schema.String,
	id_token: Schema.optional(Schema.String),
	expires_in: Schema.optional(Schema.Finite),
	scope: Schema.optional(Schema.String),
	refresh_token: Schema.optional(Schema.String),
	issuer: Schema.optional(Schema.String),
});

/** What the app keeps of a sign-in to a local MCP server: the client it registered as, and its tokens. */
export const McpSignIn = Schema.Struct({
	clientInformation: StoredClientInformation,
	tokens: StoredTokens,
});
export type McpSignIn = typeof McpSignIn.Type;

/**
 * Signs in to the MCP server at `serverUrl` in the member's browser:
 * registers the app as a client, sends the browser to the server's sign-in
 * page with PKCE, and takes the code it is sent back with on a loopback
 * listener. Every request stays on this machine, and the whole sign-in gives
 * up, closing its port, after {@link SIGN_IN_TIMEOUT_MS} or once `cancel`
 * aborts.
 */
export async function signInWithBrowser(serverUrl: URL, cancel: AbortSignal): Promise<McpSignIn> {
	const finished = new AbortController();
	const signal = AbortSignal.any([
		cancel,
		finished.signal,
		AbortSignal.timeout(SIGN_IN_TIMEOUT_MS),
	]);
	signal.throwIfAborted();
	const client = new Client({ name: "Sugabots", version: app.getVersion() });
	const fetchFn = loopbackFetch(signal);
	const listener = await listenOnLoopback();
	const closePort = () => {
		listener.server.close();
		listener.server.closeAllConnections();
	};
	signal.addEventListener("abort", closePort, { once: true });
	try {
		signal.throwIfAborted();
		const redirectUrl = `http://${LOOPBACK_ADDRESS}:${listener.port}${CALLBACK_PATH}`;
		const state = randomBytes(24).toString("base64url");
		// Listening before the browser opens, so a quick redirect isn't missed.
		const redirected = redirectedCode(listener.server, state, signal);
		// Awaited once the browser is open; until then, a rejection isn't unhandled.
		redirected.catch(() => {});
		let clientInformation: OAuthClientInformationMixed | undefined;
		let tokens: OAuthTokens | undefined;
		let codeVerifier: string | undefined;
		let discovery: OAuthDiscoveryState | undefined;
		let openedBrowser = false;
		// Never handed the client registered before: its redirect URL had another port.
		const provider: OAuthClientProvider = {
			redirectUrl,
			get clientMetadata(): OAuthClientMetadata {
				const offersRefresh =
					discovery?.authorizationServerMetadata?.grant_types_supported?.includes("refresh_token");
				return {
					client_name: "Sugabots",
					redirect_uris: [redirectUrl],
					grant_types: offersRefresh
						? ["authorization_code", "refresh_token"]
						: ["authorization_code"],
					response_types: ["code"],
					token_endpoint_auth_method: "none",
				};
			},
			// The SDK saves discovery before registering the client. Use its metadata for grants.
			saveDiscoveryState: (discovered) => {
				discovery = discovered;
			},
			discoveryState: () => discovery,
			state: () => state,
			clientInformation: () => clientInformation,
			saveClientInformation: (information) => {
				clientInformation = information;
			},
			tokens: () => tokens,
			saveTokens: (issued) => {
				tokens = issued;
			},
			redirectToAuthorization: async (url) => {
				signal.throwIfAborted();
				await openInBrowser(url);
				openedBrowser = true;
			},
			saveCodeVerifier: (verifier) => {
				codeVerifier = verifier;
			},
			codeVerifier: () => {
				if (!codeVerifier) throw new Error("No sign-in is under way");
				return codeVerifier;
			},
		};
		const transport = new StreamableHTTPClientTransport(serverUrl, {
			authProvider: provider,
			fetch: fetchFn,
		});
		try {
			await client.connect(transport, { signal, timeout: SIGN_IN_TIMEOUT_MS });
		} catch (error) {
			if (!(error instanceof UnauthorizedError) || !openedBrowser) throw error;
			await transport.finishAuth(await redirected);
		}
		if (!clientInformation || !tokens) throw new Error("The server issued no tokens.");
		return Schema.decodeSync(McpSignIn)({ clientInformation, tokens });
	} catch (error) {
		if (signal.aborted && !cancel.aborted) throw new Error("Signing in took too long. Try again.");
		throw error;
	} finally {
		signal.removeEventListener("abort", closePort);
		finished.abort();
		closePort();
		await client.close();
	}
}

/**
 * The provider a local MCP server's client uses its stored sign-in through.
 * It refreshes tokens when the server offers that, reporting each change to
 * `changed`, and throws the SDK's `UnauthorizedError` wherever the member
 * would have to sign in again, dropping the sign-in it can no longer use.
 */
export function storedSignInProvider(
	signIn: McpSignIn,
	changed: (signIn: McpSignIn | undefined) => void,
): OAuthClientProvider {
	let current: McpSignIn | undefined = signIn;
	const drop = () => {
		current = undefined;
		changed(undefined);
	};
	return {
		redirectUrl: NO_REDIRECT_URL,
		clientMetadata: { redirect_uris: [NO_REDIRECT_URL] },
		clientInformation: () => {
			if (!current) throw new UnauthorizedError(SIGN_IN_AGAIN);
			return current.clientInformation;
		},
		tokens: () => current?.tokens,
		saveTokens: (tokens) => {
			if (!current) throw new UnauthorizedError(SIGN_IN_AGAIN);
			current = Schema.decodeSync(McpSignIn)({ ...current, tokens });
			changed(current);
		},
		redirectToAuthorization: () => {
			drop();
			throw new UnauthorizedError(SIGN_IN_AGAIN);
		},
		saveCodeVerifier: () => {},
		codeVerifier: () => {
			throw new UnauthorizedError(SIGN_IN_AGAIN);
		},
		invalidateCredentials: (scope) => {
			if (scope === "all" || scope === "client" || scope === "tokens") drop();
		},
	};
}

/** The sign-in page an authorization server named, which, like every address a sign-in reaches, must be on this machine. */
async function openInBrowser(url: URL): Promise<void> {
	if (!isLoopbackUrl(url)) {
		throw new Error(`The sign-in page, at ${url.host}, isn't on this computer.`);
	}
	await shell.openExternal(url.href);
}

async function listenOnLoopback(): Promise<{ server: Server; port: number }> {
	const server = createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, LOOPBACK_ADDRESS, resolve);
	});
	const { port } = server.address() as AddressInfo;
	return { server, port };
}

/**
 * The code the browser brings back to `server` with `state`, or why it
 * brought none. The first such redirect is the only one taken, after which
 * the server stops accepting.
 */
function redirectedCode(server: Server, state: string, signal: AbortSignal): Promise<string> {
	signal.throwIfAborted();
	const code = new Promise<string>((resolve, reject) => {
		let answered = false;
		server.on("request", (request, response) => {
			const url = URL.parse(request.url ?? "", `http://${LOOPBACK_ADDRESS}`);
			if (!url) {
				response.writeHead(httpStatus.HTTP_STATUS_BAD_REQUEST).end();
				return;
			}
			// Anything else on the machine can reach this port, so only the redirect with our state counts.
			if (answered || url.pathname !== CALLBACK_PATH || url.searchParams.get("state") !== state) {
				response.writeHead(httpStatus.HTTP_STATUS_NOT_FOUND).end();
				return;
			}
			answered = true;
			server.close();
			const code = url.searchParams.get("code");
			const message = code
				? "Signed in. You can close this tab and go back to Sugabots."
				: "Signing in didn't finish. Go back to Sugabots to try again.";
			response
				.writeHead(httpStatus.HTTP_STATUS_OK, { "content-type": "text/plain; charset=utf-8" })
				.end(message);
			if (code) resolve(code);
			else
				reject(new Error(url.searchParams.get("error_description") ?? "Signing in was cancelled."));
		});
	});
	return untilAborted(code, signal);
}
