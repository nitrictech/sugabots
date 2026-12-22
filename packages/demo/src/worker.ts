import type { DurableObjectNamespace } from "@cloudflare/workers-types";
import { Server as Directory, Workspace as WorkspaceDatabase } from "@sugabots/server/worker";
import { Console, Context, Effect } from "effect";
import { directoryPart, workspacePart } from "./command.ts";
import type { Handoff } from "./handoff.ts";

type Profile = Parameters<WorkspaceDatabase["provision"]>[0];

/** What the directory sends a workspace to run its part of a demo command with. */
interface WorkspaceHandoff {
	readonly handoff: Handoff<unknown>;
	/** The profiles of `handoff.members`: never a password or session token. */
	readonly profiles: readonly Profile[];
}

/**
 * The directory, with the development build's one extra RPC method. The
 * public gateway routes HTTP to the inherited application unchanged.
 */
export class Server extends Directory {
	async runDemo(args: string[]) {
		const { context, run } = await this.application;
		const console = Context.get(context, Console.Console);
		return streamLines(async (print, signal) => {
			const handoff = await run(printingTo(directoryPart(args), console, print), { signal });
			await this.flush();
			const profiles = handoff.members.map((memberId) => this.profileOf(memberId));
			const workspaces = this.env.WORKSPACES as unknown as DurableObjectNamespace<Workspace>;
			const output = await workspaces
				.getByName(handoff.workspaceId)
				.runDemo(args, { handoff, profiles });
			return output as unknown as ReadableStream<Uint8Array>;
		});
	}
}

/** A workspace's database, which the directory runs the rest of a demo command in. */
export class Workspace extends WorkspaceDatabase {
	async runDemo(args: string[], { handoff, profiles }: WorkspaceHandoff) {
		const { context, run } = await this.application;
		const console = Context.get(context, Console.Console);
		return streamLines(async (print, signal) => {
			await this.guard();
			await this.applyProfiles(profiles);
			await run(printingTo(workspacePart(args, handoff), console, print), { signal });
			// Send the listings the command changed to the directory before answering.
			await this.flush();
			return undefined;
		});
	}
}

/** `effect`, with what it logs going to `print`. */
const printingTo = <A, E, R>(
	effect: Effect.Effect<A, E, R>,
	console: Console.Console,
	print: (...parts: unknown[]) => void,
) => effect.pipe(Effect.provideService(Console.Console, { ...console, log: print }));

/**
 * A stream of the lines `work` prints, then of the stream it returns, if
 * any. Cancelling it aborts `work`.
 */
function streamLines(
	work: (
		print: (...parts: unknown[]) => void,
		signal: AbortSignal,
	) => Promise<ReadableStream<Uint8Array> | undefined>,
) {
	const encoder = new TextEncoder();
	const controller = new AbortController();
	let rest: ReadableStreamDefaultReader<Uint8Array> | undefined;
	return new ReadableStream<Uint8Array>({
		start(output) {
			const print = (...parts: unknown[]) => output.enqueue(encoder.encode(`${parts.join(" ")}\n`));
			void work(print, controller.signal)
				.then(async (next) => {
					rest = next?.getReader();
					for (let read = await rest?.read(); read && !read.done; read = await rest?.read()) {
						output.enqueue(read.value);
					}
					output.close();
				})
				.catch((error) => {
					console.error("Demo command failed", error);
					output.error(error);
				});
		},
		cancel(reason) {
			controller.abort();
			return rest?.cancel(reason);
		},
	});
}

interface Commands {
	readonly SERVER: DurableObjectNamespace<Server>;
	readonly DEMO_KEY: string;
}

export default {
	async fetch(request: Request, env: Commands) {
		if (
			request.method !== "POST" ||
			!env.DEMO_KEY ||
			request.headers.get("authorization") !== `Bearer ${env.DEMO_KEY}`
		) {
			return new Response(null, { status: 404 });
		}
		const args: unknown = await request.json();
		if (!Array.isArray(args) || !args.every((value) => typeof value === "string"))
			return new Response(null, { status: 400 });
		const result = await env.SERVER.getByName("sugabots").runDemo(args);
		return new Response(result as unknown as ReadableStream<Uint8Array>, {
			headers: { "content-type": "text/plain; charset=utf-8" },
		});
	},
};
