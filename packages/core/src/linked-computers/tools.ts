export * as LinkedComputerTools from "./tools.ts";

import {
	type ConnectorAccess,
	connectorToolKey,
	connectorToolWritesOrDeletes,
	slugify,
} from "@sugabots/contracts";
import {
	MissingArguments,
	Offline,
	RequestFailed,
	UnknownOutcome,
} from "@sugabots/contracts/errors/linked-computers";
import {
	type ApprovalNeeded,
	ApprovalRefused,
	ResourceHidden,
} from "@sugabots/contracts/errors/proofs";
import type { InputOf } from "@sugabots/contracts/operations";
import type { JSONSchema7 } from "ai";
import { eq, sql } from "drizzle-orm";
import { Clock, Context, Duration, Effect, Layer } from "effect";
import { LISTING_FAILURE_LIFETIME, LISTING_LIFETIME } from "../chats/tools/connector-catalog.ts";
import { missingArguments } from "../chats/tools/tool-search/tool.ts";
import { Turns } from "../chats/turns/turns.ts";
import { type Database, query, transaction } from "../database/database.ts";
import type { Call } from "../operations/operation.ts";
import type { BotPrincipal } from "../principal.ts";
import { type Approved, proveLinkedComputerToolApproved } from "../proofs/approved.ts";
import {
	type CanUseLinkedComputer,
	linkedComputersFor,
	proveCanUseLinkedComputer,
	proveCanUseLinkedComputers,
	readLinkedComputerListing,
} from "../proofs/can-use-linked-computer.ts";
import { type Named, named } from "../proofs/proof.ts";
import type { RunsTurn } from "../proofs/runs-turn.ts";
import {
	type ConnectorSessions,
	turnConnectorSessions,
} from "../providers/connectors/connector-sessions.ts";
import {
	connectServer,
	type ServerSession,
	type ServerToolDefinitions,
} from "../providers/connectors/mcp.ts";
import { processLayer, Tier } from "../tiers.ts";
import { LinkedComputerLinks } from "./linked-computer-links.ts";
import { linkedComputer } from "./sql.ts";

export interface Interface {
	readonly offer: (
		principal: BotPrincipal,
		connectorHandles: Iterable<string>,
	) => Effect.Effect<LinkedComputerCatalog, never, Database>;
	readonly searchOffers: (
		principal: BotPrincipal,
	) => Effect.Effect<LinkedComputerCatalog["tools"], never, Database>;
	readonly call: <P, T, X, C, I>(
		running: RunsTurn<P, T>,
		acting: Named<P, BotPrincipal>,
		calling: Named<X, Call>,
		input: Named<I, InputOf<"linkedComputers.callTool">>,
		computer: Named<C, string>,
	) => Effect.Effect<
		unknown,
		| ResourceHidden
		| ApprovalNeeded
		| ApprovalRefused
		| Offline
		| MissingArguments
		| RequestFailed
		| UnknownOutcome
		| Turns.FenceRefusal,
		Database | Turns.Records.Service
	>;
	readonly release: (execution: {
		readonly turn: string;
		readonly executionNumber?: number;
	}) => Effect.Effect<void>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/LinkedComputerTools",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.map(LinkedComputerLinks.Service, from);

export const layerNoDeps = processLayer(Layer.effect(Service, make));
// The relay is shared with the app's link endpoint and provided by the process.
export const layer = layerNoDeps;

const emptyCatalog = (): LinkedComputerCatalog => ({ computers: [], tools: {} });

export function from(links: LinkedComputerLinks.Interface): Interface {
	const turns = turnConnectorSessions<{ tools: LinkedComputerCatalog["tools"] }>(() => ({
		tools: {},
	}));
	const offer = linkedComputerToolOffers(links);

	return Service.of({
		offer: (principal, connectorHandles) =>
			Effect.gen(function* () {
				const computers = yield* linkedComputerRowsFor(principal);
				if (computers.length === 0) {
					yield* turns.release(principal);
					return emptyCatalog();
				}
				const turn = yield* turns.acquire(principal);
				if (!turn) return emptyCatalog();
				const catalog = yield* offer(principal, computers, connectorHandles, turn.sessions);
				if (!turns.isCurrent(principal.turn, turn)) return emptyCatalog();
				turn.state.tools = catalog.tools;
				return catalog;
			}),
		searchOffers: (principal) =>
			Effect.gen(function* () {
				const turn = turns.get(principal.turn, principal.executionNumber);
				if (!turn || Object.keys(turn.state.tools).length === 0) return {};
				const owned = new Set((yield* linkedComputerRowsFor(principal)).map(({ id }) => id));
				return Object.fromEntries(
					Object.entries(turn.state.tools).filter(([, tool]) => owned.has(tool.linkedComputer)),
				);
			}),
		call: (running, acting, calling, args, computer) =>
			Effect.gen(function* () {
				const hidden = new ResourceHidden({ resource: "linked computer" });
				const use = yield* proveCanUseLinkedComputer(acting, computer);
				const listing = yield* readLinkedComputerListing(use);
				if (!listing.online) return yield* new Offline();
				const findTool = (tools: typeof listing.tools) =>
					tools?.findLast((tool) => tool.name === args.value.tool);
				const approve = (tool: ServerToolDefinitions[number]) => {
					const missing = missingArguments(tool.inputSchema as JSONSchema7, args.value.arguments);
					if (missing.length > 0) return Effect.fail(new MissingArguments({ arguments: missing }));
					return proveLinkedComputerToolApproved(
						acting,
						calling,
						args,
						computer,
						gatewayToolWritesOrDeletes(tool),
					);
				};
				const cached = findTool(listing.tools);
				if (
					calling.value.kind === "approvalCheck" &&
					cached &&
					listingIsFresh(listing, yield* Clock.currentTimeMillis)
				)
					return yield* approve(cached);

				const turn = turns.get(running.turn.value, running.execution);
				if (!turn) return yield* hidden;
				return yield* withGateway(links, turn.sessions, use, (session) =>
					Effect.gen(function* () {
						const latest = yield* readLinkedComputerListing(use);
						if (!latest.online) return yield* new Offline();
						let tool = findTool(latest.tools);
						if (!tool || !listingIsFresh(latest, yield* Clock.currentTimeMillis)) {
							tool = findTool(yield* refreshGatewayListing(use, session));
						}
						if (!tool) return yield* hidden;
						const approved = yield* approve(tool);
						return yield* runGatewayTool(running, approved, session, tool);
					}),
				);
			}),
		release: turns.release,
	});
}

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

function withGateway<P, C, A, E, R>(
	links: LinkedComputerLinks.Interface,
	sessions: ConnectorSessions,
	use: CanUseLinkedComputer<P, C>,
	work: (session: ServerSession) => Effect.Effect<A, E, R>,
) {
	return Effect.gen(function* () {
		const context = yield* Effect.context<R>();
		const id = use.id.value;
		const result = yield* gatewayRequest((signal) =>
			sessions.use(
				id,
				() => connectServer({ url: gatewayUrl, headers: {} }, links.fetchFor(id)),
				(session) => Effect.runPromiseExitWith(context)(work(session), { signal }),
			),
		);
		return yield* result;
	});
}

const gatewayRequest = <A>(request: (signal: AbortSignal) => Promise<A>) =>
	Effect.tryPromise({
		try: request,
		catch: (cause) => {
			if (cause instanceof RequestFailed) return cause;
			// The MCP client can wrap transport errors with a cause.
			const seen = new Set<Error>();
			for (let error = cause; error instanceof Error && !seen.has(error); error = error.cause) {
				if (error instanceof Offline || error instanceof UnknownOutcome) return error;
				seen.add(error);
			}
			return new RequestFailed({ reason: cause instanceof Error ? cause.message : String(cause) });
		},
	});

const runGatewayTool = <P, T, X, C>(
	running: RunsTurn<P, T>,
	approved: Approved<NoInfer<P>, X, [C], "linkedComputers.callTool">,
	session: ServerSession,
	tool: ServerToolDefinitions[number],
) =>
	Effect.gen(function* () {
		const call = approved.call.value;
		if (call.kind !== "toolCall") return yield* new ApprovalRefused();
		// Fence every dispatch. Only writes and deletes prevent a fresh attempt,
		// which would send the call again with a new ID.
		yield* transaction(
			Turns.holdTurnForToolWrite(running, "running", "update").pipe(
				Effect.andThen(
					gatewayToolWritesOrDeletes(tool)
						? Effect.flatMap(Turns.Records.Service, (records) => records.markActed(running))
						: Effect.void,
				),
			),
		);
		return yield* gatewayRequest((signal) =>
			session.run(
				{ definitions: { tools: [tool] } },
				approved.input.tool,
				approved.input.arguments,
				{
					toolCallId: approved.sdkToolCallId ?? call.toolCall,
					messages: [],
					abortSignal: signal,
					context: undefined,
				},
			),
		);
	});

function listingIsFresh(
	computer: { tools: ServerToolDefinitions | null; toolsListedAt: Date | null },
	now: number,
) {
	return (
		computer.tools !== null &&
		computer.toolsListedAt !== null &&
		now - computer.toolsListedAt.getTime() < Duration.toMillis(LISTING_LIFETIME)
	);
}

const refreshGatewayListing = <P, C>(use: CanUseLinkedComputer<P, C>, session: ServerSession) =>
	Effect.gen(function* () {
		const {
			definitions: { tools },
		} = yield* gatewayRequest(session.list);
		yield* query((db) =>
			db
				.update(linkedComputer)
				.set({ tools, toolsListedAt: sql`clock_timestamp()` })
				.where(eq(linkedComputer.id, use.id.value)),
		);
		return tools;
	});

function gatewayToolWritesOrDeletes(tool: ServerToolDefinitions[number]) {
	return connectorToolWritesOrDeletes({ readOnly: tool.annotations?.readOnlyHint ?? null });
}

const linkedComputerRowsFor = (principal: BotPrincipal) =>
	named(principal, (acting) =>
		proveCanUseLinkedComputers(acting).pipe(
			Effect.flatMap(linkedComputersFor),
			Effect.orElseSucceed(() => []),
		),
	);

function linkedComputerToolOffers(links: LinkedComputerLinks.Interface) {
	const failedUntil = new Map<string, number>();
	return (
		principal: BotPrincipal,
		rows: Effect.Success<ReturnType<typeof linkedComputerRowsFor>>,
		connectorHandles: Iterable<string>,
		sessions: ConnectorSessions,
	): Effect.Effect<LinkedComputerCatalog, never, Database> =>
		Effect.gen(function* () {
			const now = yield* Clock.currentTimeMillis;
			for (const [generation, until] of failedUntil) {
				if (until <= now) failedUntil.delete(generation);
			}
			const taken = new Set(connectorHandles);
			const computers = rows.map((computer) => {
				const slug = slugify(computer.name) || "computer";
				let handle = slug;
				for (let suffix = 2; taken.has(handle); suffix++) handle = `${slug}-${suffix}`;
				taken.add(handle);
				return { ...computer, handle };
			});
			const listings = yield* Effect.forEach(
				computers,
				(computer) =>
					Effect.gen(function* () {
						if (
							!computer.online ||
							!computer.generation ||
							listingIsFresh(computer, now) ||
							failedUntil.has(computer.generation)
						)
							return computer.tools ?? [];
						return yield* named(principal, computer.id, (acting, id) =>
							Effect.gen(function* () {
								const use = yield* proveCanUseLinkedComputer(acting, id);
								const listing = yield* readLinkedComputerListing(use);
								if (listingIsFresh(listing, now)) return listing.tools ?? [];
								if (!listing.online) return yield* new Offline();
								return yield* withGateway(links, sessions, use, (session) =>
									refreshGatewayListing(use, session),
								);
							}),
						);
					}).pipe(
						Effect.catch((error) =>
							Effect.gen(function* () {
								if (error._tag === "ResourceHidden") return [];
								const failedAt = yield* Clock.currentTimeMillis;
								if (computer.generation) {
									failedUntil.set(
										computer.generation,
										failedAt + Duration.toMillis(LISTING_FAILURE_LIFETIME),
									);
								}
								yield* Effect.logWarning("Couldn't list a linked computer's tools", {
									linkedComputer: computer.id,
									error,
								});
								return computer.tools ?? [];
							}),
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
}
