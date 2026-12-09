import {
	type ConnectorAccess,
	connectorToolKey,
	connectorToolWritesOrDeletes,
	slugify,
} from "@sugabots/contracts";
import {
	Offline,
	RequestFailed,
	UnknownOutcome,
} from "@sugabots/contracts/errors/linked-computers";
import { ApprovalRefused } from "@sugabots/contracts/errors/proofs";
import type { JSONSchema7 } from "ai";
import { eq, sql } from "drizzle-orm";
import { Effect } from "effect";
import { Turns } from "../chats/turns/turns.ts";
import { type Database, query, transaction } from "../database/database.ts";
import type { BotPrincipal } from "../principal.ts";
import type { Approved } from "../proofs/approved.ts";
import {
	linkedComputersFor,
	proveCanUseLinkedComputers,
} from "../proofs/can-use-linked-computer.ts";
import { named } from "../proofs/proof.ts";
import type { RunsTurn } from "../proofs/runs-turn.ts";
import {
	connectServer,
	type ServerListing,
	type ServerSession,
	type ServerToolDefinitions,
} from "../providers/connectors/mcp.ts";
import type { LinkedComputerLinks } from "./linked-computer-links.ts";
import { linkedComputer } from "./sql.ts";

export interface OfferedLinkedComputerTool {
	readonly linkedComputer: string;
	readonly handle: string;
	readonly remoteToolName: string;
	readonly description: string;
	readonly inputSchema: JSONSchema7;
	readonly access: ConnectorAccess;
	readonly writeOrDelete: boolean;
}

export interface LinkedComputerCatalog {
	readonly tools: Readonly<Record<string, OfferedLinkedComputerTool>>;
	readonly computers: readonly { name: string; handle: string; online: boolean }[];
}

const gatewayUrl = "http://linked-computer/mcp";

export function openGateway(
	links: LinkedComputerLinks.Interface,
	computer: { id: string; online: boolean },
) {
	if (!computer.online) return Effect.fail(new Offline());
	return Effect.acquireRelease(
		gatewayRequest(async () => {
			let lostOutcome: UnknownOutcome | undefined;
			const session = await connectServer(
				{ url: gatewayUrl, headers: {} },
				links.fetchFor(computer.id),
				(cause) => {
					// The MCP client turns an SSE failure into a generic JSON-RPC error.
					if (cause instanceof UnknownOutcome) lostOutcome = cause;
				},
			);
			return {
				...session,
				run: async (...args: Parameters<typeof session.run>) => {
					lostOutcome = undefined;
					const result = await session.run(...args);
					if (lostOutcome) throw lostOutcome;
					return result;
				},
			};
		}),
		(session) => Effect.promise(() => session.close().catch(() => undefined)),
	);
}

export const gatewayRequest = <A>(request: (signal: AbortSignal) => Promise<A>) =>
	Effect.tryPromise({
		try: request,
		catch: (cause) =>
			cause instanceof Offline || cause instanceof UnknownOutcome || cause instanceof RequestFailed
				? cause
				: new RequestFailed({ reason: cause instanceof Error ? cause.message : String(cause) }),
	});

export const runGatewayTool = <P, T, X, C>(
	running: RunsTurn<P, T>,
	approved: Approved<NoInfer<P>, X, [C], "linkedComputers.callTool">,
	session: ServerSession,
	listing: ServerListing,
) =>
	Effect.gen(function* () {
		const call = approved.call.value;
		if (call.kind !== "toolCall") return yield* new ApprovalRefused();
		yield* transaction(Turns.holdTurnForToolWrite(running));
		return yield* gatewayRequest((signal) =>
			session.run(listing, approved.input.tool, approved.input.arguments, {
				toolCallId: approved.sdkToolCallId ?? call.toolCall,
				messages: [],
				abortSignal: signal,
				context: undefined,
			}),
		).pipe(
			Effect.catchTag("LinkedComputerUnknownOutcome", (error) =>
				Effect.gen(function* () {
					const records = yield* Turns.Records.Service;
					// A fresh turn attempt could make the same request with a new call ID.
					yield* records.markActed(running);
					return yield* error;
				}),
			),
		);
	});

export const recordListing = (id: string, tools: ServerToolDefinitions) =>
	query((db) =>
		db
			.update(linkedComputer)
			.set({ tools, toolsListedAt: sql`clock_timestamp()` })
			.where(eq(linkedComputer.id, id)),
	);

export function gatewayToolWritesOrDeletes(tool: ServerToolDefinitions[number]) {
	return connectorToolWritesOrDeletes({ readOnly: tool.annotations?.readOnlyHint ?? null });
}

export const linkedComputerRowsFor = (principal: BotPrincipal) =>
	named(principal, (acting) =>
		proveCanUseLinkedComputers(acting).pipe(
			Effect.flatMap(linkedComputersFor),
			Effect.orElseSucceed(() => []),
		),
	);

export const offerLinkedComputerTools = (
	links: LinkedComputerLinks.Interface,
	principal: BotPrincipal,
	connectorHandles: Iterable<string>,
): Effect.Effect<LinkedComputerCatalog, never, Database> =>
	Effect.gen(function* () {
		const taken = new Set(connectorHandles);
		const computers = (yield* linkedComputerRowsFor(principal)).map((computer) => {
			const slug = slugify(computer.name) || "computer";
			let handle = slug;
			for (let suffix = 2; taken.has(handle); suffix++) handle = `${slug}-${suffix}`;
			taken.add(handle);
			return { ...computer, handle };
		});
		const listings = yield* Effect.forEach(
			computers,
			(computer) =>
				Effect.scoped(
					Effect.gen(function* () {
						if (!computer.online) return computer.tools ?? [];
						const session = yield* openGateway(links, computer);
						const { definitions } = yield* gatewayRequest(session.list);
						yield* recordListing(computer.id, definitions.tools);
						return definitions.tools;
					}),
				).pipe(
					Effect.catch((error) =>
						Effect.logWarning("Couldn't list a linked computer's tools", {
							linkedComputer: computer.id,
							error,
						}).pipe(Effect.as(computer.tools ?? [])),
					),
					Effect.map((tools) =>
						tools.map(
							(tool) =>
								[
									connectorToolKey(computer.handle, tool.name),
									{
										linkedComputer: computer.id,
										handle: computer.handle,
										remoteToolName: tool.name,
										description: tool.description ?? "",
										inputSchema: tool.inputSchema as JSONSchema7,
										access: "allow",
										writeOrDelete: gatewayToolWritesOrDeletes(tool),
									} satisfies OfferedLinkedComputerTool,
								] as const,
						),
					),
				),
			{ concurrency: 4 },
		);
		return {
			computers: computers.map(({ name, handle, online }) => ({ name, handle, online })),
			tools: Object.fromEntries(listings.flat()),
		};
	});
