// Exercise the same reconnects as the web app. Bundle the SDK for Node,
// which cannot strip all the TypeScript syntax in its dependency tree.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

async function loadSdk() {
	const directory = await mkdtemp(join(tmpdir(), "sugabots-sdk-"));
	try {
		const outfile = join(directory, "events.mjs");
		await build({
			entryPoints: [join(import.meta.dirname, "../../packages/sdk/src/events.ts")],
			bundle: true,
			format: "esm",
			platform: "node",
			outfile,
		});
		return await import(pathToFileURL(outfile).href);
	} finally {
		await rm(directory, { recursive: true, force: true });
	}
}

const { createEventsApi } = await loadSdk();

export function live(user, origin, path, disconnect) {
	const events = [];
	const resumes = [];
	const drop = new AbortController();
	let connections = 0;
	const api = createEventsApi({
		baseUrl: `${origin}/api`,
		fetch(url, init) {
			connections++;
			const cursor = new Headers(init.headers).get("last-event-id");
			if (cursor) resumes.push(cursor);
			const signal =
				disconnect && !drop.signal.aborted
					? AbortSignal.any([init.signal, drop.signal])
					: init.signal;
			return user.send(new URL(url).pathname.slice("/api".length), { ...init, signal });
		},
	});
	const [, resource, id] = path.split("/");
	const stream =
		resource === "chats" ? api.chat(id) : resource === "workspaces" ? api.workspace(id) : api.me();
	const ended = (async () => {
		for await (const event of stream) {
			events.push({ event, seen: performance.now() });
			// Drop only the transport. The SDK must reconnect and resume
			// from a durable event even though deltas have no id.
			if (disconnect && event.type === "message.delta" && !drop.signal.aborted) drop.abort();
		}
	})();
	return {
		events,
		ended,
		resumes,
		get reconnects() {
			return connections - 1;
		},
		close() {
			stream.close();
			return ended;
		},
	};
}
