import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WEB_ORIGIN } from "../../src/http/app.test-support.ts";
import { buildWorkers } from "./build.ts";

/**
 * The desktop viewer's WebSocket, served by workerd on a real port: the API
 * relays the member's socket to the desktop's, here a stand-in that signs a
 * viewer in as Xvnc does, with VNC authentication, then echoes what it is
 * sent. `viewer.worker.ts` says how each case's desktop is opened.
 */
const WORKERD = new URL("../../../../node_modules/.bin/workerd", import.meta.url).pathname;
const PATH =
	"/api/chats/0199a3a0-0000-7000-8000-000000000001/bots/0199a3a0-0000-7000-8000-000000000002/desktop";
const SOCKET_TIMEOUT_MS = 5_000;

let workerd: ChildProcess;
let port: number;

beforeAll(async () => {
	await buildWorkers();
	port = await freePort();
	workerd = spawn(WORKERD, ["serve", "config.capnp", "--socket-addr", `http=127.0.0.1:${port}`], {
		cwd: new URL(".", import.meta.url).pathname,
		stdio: ["ignore", "inherit", "inherit"],
	});
	await listening(`http://127.0.0.1:${port}/`);
}, 60_000);

afterAll(() => {
	workerd?.kill();
});

/** A viewer's socket to the case's desktop, opened as the web app opens it for Sam. */
function openViewer(scenario: string) {
	const socket = new WebSocket(`ws://127.0.0.1:${port}${PATH}?case=${scenario}`, {
		headers: { origin: WEB_ORIGIN, cookie: "session=good" },
	} as unknown as string[]);
	socket.binaryType = "arraybuffer";
	return socket;
}

/**
 * Plays noVNC's side of the handshake, answering each frame with its next
 * step: its version, no authentication, then a message. Resolves with every
 * frame the viewer received once it has `count` or the socket closes.
 */
function signInAsNoVnc(socket: WebSocket, count: number) {
	const frames: string[] = [];
	const replies = [new TextEncoder().encode("RFB 003.008\n"), Uint8Array.of(1)];
	return new Promise<{ frames: string[]; closed: boolean }>((resolve, reject) => {
		socket.onmessage = (event) => {
			frames.push(new TextDecoder().decode(event.data as ArrayBuffer));
			const reply = replies[frames.length - 1];
			if (frames.length <= replies.length + 1) {
				socket.send(reply ?? new TextEncoder().encode("hello"));
			}
			if (frames.length === count) resolve({ frames, closed: false });
		};
		socket.onclose = () => resolve({ frames, closed: true });
		socket.onerror = () => reject(new Error("The socket failed"));
		setTimeout(() => reject(new Error("The socket stayed open")), SOCKET_TIMEOUT_MS);
	});
}

function closed(socket: WebSocket) {
	return new Promise<void>((resolve, reject) => {
		socket.onclose = () => resolve();
		socket.onerror = () => reject(new Error("The socket failed"));
		setTimeout(() => reject(new Error("The socket stayed open")), SOCKET_TIMEOUT_MS);
	});
}

describe("the desktop viewer's WebSocket on workerd", () => {
	it("logs a current user in to the desktop without its password, then relays both ways", async () => {
		const socket = openViewer("open");

		const { frames } = await signInAsNoVnc(socket, 4);
		socket.close();

		expect(frames).toEqual(["RFB 003.008\n", "\u0001\u0001", "\u0000\u0000\u0000\u0000", "hello"]);
	});

	it("closes the socket without signing the viewer in when the desktop refuses its password", async () => {
		const socket = openViewer("wrongPassword");

		const { frames, closed } = await signInAsNoVnc(socket, 3);

		expect(closed).toBe(true);
		expect(frames).toEqual(["RFB 003.008\n", "\u0001\u0001"]);
	});

	it("closes the socket once the member may no longer see the desktop", async () => {
		await closed(openViewer("revoked"));
	});

	it("closes the socket once the viewer has been open its longest", async () => {
		await closed(openViewer("expired"));
	});
});

/** A port nothing listens on, for workerd to serve on. */
function freePort() {
	return new Promise<number>((resolve, reject) => {
		const server = createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() =>
				typeof address === "object" && address ? resolve(address.port) : reject(),
			);
		});
	});
}

/** Waits until workerd answers at `url`. */
async function listening(url: string) {
	for (let attempt = 0; attempt < 100; attempt++) {
		const answered = await fetch(url).then(
			() => true,
			() => false,
		);
		if (answered) return;
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	throw new Error("workerd didn't start");
}
