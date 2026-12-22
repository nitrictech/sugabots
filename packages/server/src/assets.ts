import type { Fetcher, Request, Response as WorkerResponse } from "@cloudflare/workers-types";

declare const Response: typeof import("@cloudflare/workers-types").Response;

/** workerd's disk service returns bytes without a media type. Never expose a
 * directory listing from disk.
 */
const mediaTypes = new Map(
	Object.entries({
		css: "text/css",
		html: "text/html",
		ico: "image/x-icon",
		js: "text/javascript",
		json: "application/json",
		jpg: "image/jpeg",
		jpeg: "image/jpeg",
		png: "image/png",
		svg: "image/svg+xml",
		webp: "image/webp",
		woff: "font/woff",
		woff2: "font/woff2",
		wasm: "application/wasm",
		webmanifest: "application/manifest+json",
	}),
);

export async function staticAsset(
	assets: Fetcher | undefined,
	request: Request,
	url: URL,
): Promise<WorkerResponse> {
	if (!assets || !["GET", "HEAD"].includes(request.method))
		return new Response(null, { status: 404 });
	const extension = /\.([a-z0-9]+)$/i.exec(url.pathname)?.[1]?.toLowerCase();
	const type = extension && mediaTypes.get(extension);
	if (!type && url.pathname.startsWith("/assets/")) return new Response(null, { status: 404 });
	if (!type) url.pathname = "/index.html";
	const response = await assets.fetch(url.href, { method: request.method });
	if (!response.ok) return response;
	const result = new Response(response.body, response);
	result.headers.set("content-type", type || "text/html");
	result.headers.set("x-content-type-options", "nosniff");
	result.headers.set(
		"cache-control",
		url.pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
	);
	return result;
}
