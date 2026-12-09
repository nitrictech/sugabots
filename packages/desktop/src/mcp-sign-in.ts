import { randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
	auth,
	discoverOAuthServerInfo,
	type OAuthClientProvider,
	UnauthorizedError,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { Schema } from "effect";
import { shell } from "electron";

/** How long the browser has to come back from signing in before the app stops listening for it. */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

const CALLBACK_PATH = "/callback";

/**
 * A provider that signs nobody in still needs a redirect URL, since `auth()`
 * takes a provider without one for a client-credentials client.
 */
const NO_REDIRECT_URL = `http://127.0.0.1${CALLBACK_PATH}`;

const SIGN_IN_AGAIN = "Sign in again in the app's This computer window.";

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
 * listener that closes once it has it.
 */
export async function signInWithBrowser(serverUrl: URL): Promise<McpSignIn> {
	const { authorizationServerMetadata } = await discoverOAuthServerInfo(serverUrl);
	const listener = await listenOnLoopback();
	try {
		const redirectUrl = `http://127.0.0.1:${listener.port}${CALLBACK_PATH}`;
		const state = randomBytes(24).toString("base64url");
		let clientInformation: OAuthClientInformationMixed | undefined;
		let tokens: OAuthTokens | undefined;
		let codeVerifier: string | undefined;
		const offersRefresh =
			authorizationServerMetadata?.grant_types_supported?.includes("refresh_token");
		const clientMetadata: OAuthClientMetadata = {
			client_name: "Sugabots",
			redirect_uris: [redirectUrl],
			grant_types: offersRefresh ? ["authorization_code", "refresh_token"] : ["authorization_code"],
			response_types: ["code"],
			token_endpoint_auth_method: "none",
		};
		// Never handed the client registered before: its redirect URL had another port.
		const provider: OAuthClientProvider = {
			redirectUrl,
			clientMetadata,
			state: () => state,
			clientInformation: () => clientInformation,
			saveClientInformation: (information) => {
				clientInformation = information;
			},
			tokens: () => tokens,
			saveTokens: (issued) => {
				tokens = issued;
			},
			redirectToAuthorization: (url) => openInBrowser(url),
			saveCodeVerifier: (verifier) => {
				codeVerifier = verifier;
			},
			codeVerifier: () => {
				if (!codeVerifier) throw new Error("No sign-in is under way");
				return codeVerifier;
			},
		};
		await auth(provider, { serverUrl });
		const code = await redirectedCode(listener.server, state);
		await auth(provider, { serverUrl, authorizationCode: code });
		if (!clientInformation || !tokens) throw new Error("The server issued no tokens.");
		return Schema.decodeSync(McpSignIn)({ clientInformation, tokens });
	} finally {
		listener.server.close();
		listener.server.closeAllConnections();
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

/** The sign-in page an authorization server named, which may only be a web page, not another program's scheme. */
async function openInBrowser(url: URL): Promise<void> {
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error(`The server's sign-in page isn't a web page: ${url.protocol}`);
	}
	await shell.openExternal(url.href);
}

async function listenOnLoopback(): Promise<{ server: Server; port: number }> {
	const server = createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", resolve);
	});
	const { port } = server.address() as AddressInfo;
	return { server, port };
}

/** The code the browser brings back to `server` with `state`, or why it brought none. */
function redirectedCode(server: Server, state: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error("Signing in took too long. Try again.")),
			SIGN_IN_TIMEOUT_MS,
		);
		server.on("request", (request, response) => {
			const url = new URL(request.url ?? "/", "http://127.0.0.1");
			// Anything else on the machine can reach this port, so only the redirect with our state counts.
			if (url.pathname !== CALLBACK_PATH || url.searchParams.get("state") !== state) {
				response.writeHead(404).end();
				return;
			}
			const code = url.searchParams.get("code");
			const message = code
				? "Signed in. You can close this tab and go back to Sugabots."
				: "Signing in didn't finish. Go back to Sugabots to try again.";
			response.writeHead(200, { "content-type": "text/plain; charset=utf-8" }).end(message);
			clearTimeout(timer);
			if (code) resolve(code);
			else
				reject(new Error(url.searchParams.get("error_description") ?? "Signing in was cancelled."));
		});
	});
}
