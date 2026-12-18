import {
	PAGE_CONTENT_POLICY,
	PAGE_READY_MESSAGE,
	PAGE_VIEWER_PATH,
	pageTokenSchema,
} from "@sugabots/contracts/file-pages";
import { FilePages } from "@sugabots/core/files/pages";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { processLayer } from "@sugabots/core/tiers";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

/**
 * The content origin has no session and serves only the empty frame. Opened
 * on its own, it sends the viewer to the app to sign in and open the address.
 * In the app it asks its parent for the authorized HTML over a private port,
 * each time it loads.
 * The sandbox gives the frame an opaque origin even outside the app.
 */
export const contentPageRoutes = Layer.effectDiscard(
	Effect.gen(function* () {
		const router = yield* HttpRouter.HttpRouter;
		const { contentOrigin, webAppUrl, trustedOrigins } = yield* ServerSettings.Service;
		if (!contentOrigin) return;
		const sentToContentOrigin = contentOriginMatcher(contentOrigin);
		const appOrigin = new URL(webAppUrl).origin;
		const frame = HttpServerResponse.html(pageFrame(appOrigin)).pipe(
			HttpServerResponse.setHeaders({
				"content-security-policy": `sandbox allow-scripts; ${PAGE_CONTENT_POLICY}; frame-ancestors ${trustedOrigins.join(" ")}`,
				"allow-csp-from": appOrigin,
				"x-content-type-options": "nosniff",
				"referrer-policy": "no-referrer",
				"cache-control": "private, no-store",
			}),
		);

		// The router caps a path parameter at 100 characters, shorter than a token.
		yield* router.add(
			"GET",
			`${FilePages.PAGE_PATH}/*`,
			Effect.gen(function* () {
				const request = yield* HttpServerRequest.HttpServerRequest;
				const path = request.url.split("?")[0] ?? "";
				if (!sentToContentOrigin(request) || !isToken(path.slice(FilePages.PAGE_PATH.length + 1))) {
					return HttpServerResponse.empty({ status: 404 });
				}
				return frame;
			}),
		);
	}),
).pipe(processLayer);

const isToken = Schema.is(pageTokenSchema);

function pageFrame(appOrigin: string) {
	const app = JSON.stringify(appOrigin);
	return `<!doctype html><script>
if (parent === window) {
	location.replace(${app} + "${PAGE_VIEWER_PATH}?token=" + location.pathname.split("/").pop());
} else {
	const { port1, port2 } = new MessageChannel();
	const waiting = setTimeout(() => {
		document.body.textContent = "Open this page again in Sugabots.";
	}, 5000);
	port1.onmessage = ({ data }) => {
		clearTimeout(waiting);
		port1.close();
		document.open();
		document.write(data);
		document.close();
	};
	parent.postMessage({ type: "${PAGE_READY_MESSAGE}", path: location.pathname }, ${app}, [port2]);
}
</script>`;
}

/**
 * The content origin serves pages and nothing else: not the API, not the web
 * app. It is the same server under another name, so without this every route
 * would answer there too.
 */
export function onlyPagesOnContentHost(contentOrigin: string | undefined) {
	const sentToContentOrigin = contentOrigin ? contentOriginMatcher(contentOrigin) : undefined;
	return <E, R>(
		effect: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
	): Effect.Effect<
		HttpServerResponse.HttpServerResponse,
		E,
		R | HttpServerRequest.HttpServerRequest
	> =>
		Effect.gen(function* () {
			if (!sentToContentOrigin) return yield* effect;
			const request = yield* HttpServerRequest.HttpServerRequest;
			const isPage = request.method === "GET" && request.url.startsWith(`${FilePages.PAGE_PATH}/`);
			if (sentToContentOrigin(request) && !isPage) {
				return HttpServerResponse.empty({ status: 404 });
			}
			return yield* effect;
		});
}

/**
 * Whether a request was sent to `contentOrigin`, by its `Host` header read as
 * a browser reads an address at that origin's scheme: case, a default port
 * however written, and the trailing dot of a fully qualified name don't count.
 */
function contentOriginMatcher(contentOrigin: string) {
	const content = new URL(contentOrigin);
	const target = canonicalHost(content);
	return (request: HttpServerRequest.HttpServerRequest) => {
		const host = request.headers.host;
		if (!host || !URL.canParse(`${content.protocol}//${host}`)) return false;
		return canonicalHost(new URL(`${content.protocol}//${host}`)) === target;
	};
}

const canonicalHost = (url: URL) => `${url.hostname.replace(/\.$/, "")}:${url.port}`;
