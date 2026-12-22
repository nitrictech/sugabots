import type {
	AbortSignal,
	WebSocket,
	Headers as WorkerHeaders,
	Response as WorkerResponse,
} from "@cloudflare/workers-types";
import {
	eventSocketHeader,
	streamBufferBytes,
	streamMaxAgeMs,
	streamPingMs,
} from "./partition/protocol.ts";

declare const Headers: typeof WorkerHeaders;
declare const Response: typeof WorkerResponse;

/** Only the gateway keeps HTTP open while a workspace is idle. Disconnect
 * slow readers at a bounded backlog so they can replay from their last id.
 */
export function eventResponse(
	response: WorkerResponse,
	socket: WebSocket,
	signal: AbortSignal,
	lifetimeMs: number,
) {
	const encoder = new TextEncoder();
	let close: () => void;
	const body = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				let closed = false;
				const finish = (cancelled = false) => {
					if (closed) return;
					closed = true;
					clearInterval(ping);
					clearTimeout(expire);
					signal.removeEventListener("abort", close);
					if (socket.readyState < 2) socket.close(1000, "Stream ended");
					if (!cancelled) controller.close();
				};
				close = () => finish(true);
				const send = (frame: string) => {
					if (closed) return;
					const chunk = encoder.encode(frame);
					if ((controller.desiredSize ?? 0) < chunk.byteLength) return finish();
					controller.enqueue(chunk);
				};
				const ping = setInterval(() => send(": ping\n\n"), streamPingMs);
				const expire = setTimeout(() => finish(), Math.min(streamMaxAgeMs, lifetimeMs));
				socket.addEventListener("message", ({ data }) =>
					typeof data === "string" ? send(data) : finish(),
				);
				socket.addEventListener("close", () => finish());
				socket.addEventListener("error", () => finish());
				socket.accept();
				if (signal.aborted) return finish();
				signal.addEventListener("abort", close, { once: true });
				send(": ping\n\n");
			},
			cancel: () => close(),
		},
		{ highWaterMark: streamBufferBytes, size: (chunk) => chunk.byteLength },
	);
	const headers = new Headers(response.headers);
	for (const name of [
		"connection",
		"upgrade",
		"sec-websocket-accept",
		"content-length",
		eventSocketHeader,
	])
		headers.delete(name);
	return new Response(body, { headers });
}
