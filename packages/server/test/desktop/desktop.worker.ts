import type { WebSocketPair as WorkerWebSocketPair } from "@cloudflare/workers-types";
import { answerChallenge } from "@sugabots/core/chats/tools/browser/vnc-authentication";

declare const WebSocketPair: typeof WorkerWebSocketPair;

/** The challenge the stand-in desktop asks the relay to answer. */
const CHALLENGE = Uint8Array.from({ length: 16 }, (_, index) => index * 7);

/**
 * A stand-in for websockify in front of Xvnc: it signs a viewer in with VNC
 * authentication against the password in its address's query, as Xvnc does,
 * then echoes what it is sent. It sends its version the moment the socket
 * opens, as Xvnc does, which is before the relay could ask for it.
 */
export default {
	fetch(request: Request): Response {
		const password = new URL(request.url).searchParams.get("password") ?? "";
		const { 0: client, 1: server } = new WebSocketPair();
		server.accept();
		server.binaryType = "arraybuffer";
		const steps = [
			() => server.send(Uint8Array.of(1, 2)),
			() => server.send(CHALLENGE),
			(answer: Uint8Array) => {
				const expected = answerChallenge(password, CHALLENGE);
				const accepted = answer.join() === expected.join();
				server.send(Uint8Array.of(0, 0, 0, accepted ? 0 : 1));
				if (!accepted) server.close(1000);
			},
		];
		server.addEventListener("message", (event) => {
			const frame = new Uint8Array(event.data as ArrayBuffer);
			const step = steps.shift();
			if (step) return step(frame);
			server.send(frame);
		});
		server.send(new TextEncoder().encode("RFB 003.008\n"));
		return new Response(null, {
			status: 101,
			webSocket: client,
			headers: { "sec-websocket-protocol": "binary" },
		} as ResponseInit);
	},
};
