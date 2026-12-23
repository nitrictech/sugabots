// Staging only. The public route must run this before *all* static assets,
// including SPA navigation. The application and renderer have no routes.
import gateway from "../../dist/gateway.js";
import { replyChunks } from "./reply.mjs";

function matches(input, expected) {
	const encoder = new TextEncoder();
	const a = encoder.encode(input);
	const b = encoder.encode(expected);
	return a.length === b.length && crypto.subtle.timingSafeEqual(a, b);
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (url.origin !== env.PUBLIC_URL || !env.STAGE_PASSWORD || !env.MODEL_KEY)
			return new Response(null, { status: 403 });
		const auth = request.headers.get("authorization") ?? "";
		if (url.pathname.startsWith("/__model/")) {
			if (!matches(auth, `Bearer ${env.MODEL_KEY}`)) return new Response(null, { status: 403 });
			return modelResponse(request, url.pathname, ctx);
		}
		if (!matches(auth, `Basic ${btoa(`stage:${env.STAGE_PASSWORD}`)}`)) {
			return new Response(null, {
				status: 401,
				headers: {
					"www-authenticate": 'Basic realm="Sugabots staging"',
					"cache-control": "no-store",
				},
			});
		}
		const clean = new Request(request);
		clean.headers.delete("authorization");
		if (/^\/(api|pages)(\/|$)/.test(url.pathname)) return gateway.fetch(clean, env, ctx);
		const asset = await env.ASSETS.fetch(clean);
		const response = new Response(asset.body, asset);
		response.headers.set("cache-control", "private, no-store");
		return response;
	},
};

// The staging app uses its usual HTTPS model client. Never echo or log a prompt.
async function modelResponse(request, path, ctx) {
	if (request.method === "GET" && path === "/__model/v1/models")
		return Response.json({ data: [{ id: "gpt-4o" }] });
	if (request.method !== "POST" || path !== "/__model/v1/chat/completions")
		return new Response(null, { status: 404 });
	await request.body?.cancel();
	const id = `chatcmpl-${crypto.randomUUID()}`;
	const encoder = new TextEncoder();
	const { readable, writable } = new TransformStream();
	const writer = writable.getWriter();
	const send = (delta, finish_reason = null) =>
		writer.write(
			encoder.encode(
				"data: " +
					JSON.stringify({
						id,
						model: "hiking-v1",
						object: "chat.completion.chunk",
						created: Math.floor(Date.now() / 1000),
						choices: [{ index: 0, delta, finish_reason }],
						...(finish_reason
							? { usage: { prompt_tokens: 250, completion_tokens: 11, total_tokens: 261 } }
							: {}),
					}) +
					"\n\n",
			),
		);
	async function stream() {
		await send({ role: "assistant" });
		for (const content of replyChunks()) {
			await new Promise((resolve) => setTimeout(resolve, 250));
			await send({ content });
		}
		await send({}, "stop");
		await writer.write(encoder.encode("data: [DONE]\n\n"));
		await writer.close();
	}
	ctx.waitUntil(stream().catch(() => writer.abort()));
	return new Response(readable, {
		headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
	});
}
