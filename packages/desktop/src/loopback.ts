import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

const MAX_REDIRECTS = 5;

/** Redirects a browser follows with GET and no body, whatever the request's method. */
const REDIRECTS_TO_GET = new Set([301, 302, 303]);
const REDIRECTS_KEEPING_METHOD = new Set([307, 308]);

/** Whether `url` is an HTTP or HTTPS address on this machine. */
export function isLoopbackUrl(url: URL): boolean {
	return (
		(url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTNAMES.has(url.hostname)
	);
}

/**
 * A fetch for the MCP SDK that reaches only this machine, so what a local MCP
 * server's metadata names can't send the app, or its tokens, anywhere else.
 * It follows redirects itself, checking each hop, unless the caller asked to
 * see them. `signal` aborts every request it makes.
 */
export function loopbackFetch(signal?: AbortSignal): FetchLike {
	return async (input, init = {}) => {
		const signals = [init.signal, signal].filter((each) => each != null);
		const request = { ...init, signal: signals.length > 0 ? AbortSignal.any(signals) : undefined };
		let url = new URL(input);
		for (let redirects = 0; ; redirects++) {
			if (!isLoopbackUrl(url)) {
				throw new Error(`Refused to reach ${url.host}, which isn't on this computer.`);
			}
			if (init.redirect === "manual") return fetch(url, request);
			const response = await fetch(url, { ...request, redirect: "manual" });
			const location = response.headers.get("location");
			const redirected =
				REDIRECTS_TO_GET.has(response.status) || REDIRECTS_KEEPING_METHOD.has(response.status);
			if (!redirected || !location) return response;
			if (redirects === MAX_REDIRECTS) throw new Error(`Too many redirects from ${url.host}.`);
			await response.body?.cancel();
			url = new URL(location, url);
			if (REDIRECTS_TO_GET.has(response.status) && request.method && request.method !== "HEAD") {
				request.method = "GET";
				request.body = undefined;
			}
		}
	};
}
