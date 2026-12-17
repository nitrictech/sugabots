import type { DurableObjectNamespace, ExportedHandler, Fetcher, Response as WorkerResponse } from "@cloudflare/workers-types";
import { API_BASE_PATH } from "@sugabots/contracts/http/base-path";
import { staticAsset } from "./assets.ts";
import type { Server } from "./worker.ts";

declare const Response: typeof import("@cloudflare/workers-types").Response;

interface Bindings {
	readonly SERVER: DurableObjectNamespace<Server>;
	readonly PUBLIC_URL: string;
	readonly CONTENT_ORIGIN?: string;
	readonly WEB?: Fetcher;
}

/** Account and slug uniqueness, cross-workspace sessions and event order have
 * one owner per installation. No part of a request chooses the database.
 */
const installation = "sugabots";

/** On Cloudflare static requests go straight to Workers Static Assets. On
 * one host workerd gives this Worker read-only access to the web build.
 * Only the API and sealed page requests wake the Durable Object.
 */
export default {
	fetch(request, env): Promise<WorkerResponse> | WorkerResponse {
		const url = new URL(request.url);
		if (env.CONTENT_ORIGIN && url.host === new URL(env.CONTENT_ORIGIN).host) {
			if (request.method !== "GET" || !url.pathname.startsWith("/pages/")) return new Response(null, {status: 404});
		} else {
			if (!env.PUBLIC_URL || new URL(env.PUBLIC_URL).host !== url.host) return new Response(null, {status:421});
			if (url.pathname !== API_BASE_PATH && !url.pathname.startsWith(`${API_BASE_PATH}/`)) {
				return staticAsset(env.WEB, request, url);
			}
		}
		return env.SERVER.getByName(installation).fetch(request);
	},
} satisfies ExportedHandler<Bindings>;
