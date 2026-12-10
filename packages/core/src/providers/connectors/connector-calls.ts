export * as ConnectorCalls from "./connector-calls.ts";

import { safeValidateTypes } from "@ai-sdk/provider-utils";
import { connectorToolKey } from "@sugabots/contracts";
import type { ConnectorToolsUnavailable } from "@sugabots/contracts/errors/connectors";
import { ApprovalNeeded, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { asSchema } from "ai";
import { Context, Effect, Layer } from "effect";
import { withComputerApproval } from "../../chats/tools/computer/tools.ts";
import { ConnectorCatalog, type OfferedTool } from "../../chats/tools/connector-catalog.ts";
import { withRecordedCall } from "../../chats/tools/recorded-call.ts";
import { buildCatalog, type CatalogEntry } from "../../chats/tools/tool-search/catalog.ts";
import { searchOfferedTools } from "../../chats/tools/tool-search/tool.ts";
import type { Database } from "../../database/database.ts";
import type { BotPrincipal } from "../../principal.ts";
import type { Approved } from "../../proofs/approved.ts";
import {
	type CanUseConnector,
	filterAvailableConnectorTools,
} from "../../proofs/can-use-connector.ts";
import type { RunsTurn } from "../../proofs/runs-turn.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { closeTurnSessions, turnConnectorSessions } from "./connector-sessions.ts";

export interface Interface {
	readonly checkApproval: ConnectorCatalog.Interface["checkApproval"];
	readonly refreshApprovedTool: <P, T, K, X>(
		turn: RunsTurn<P, T>,
		approved: Approved<NoInfer<P>, X, [T, K], "connectors.callTool">,
	) => Effect.Effect<boolean, ResourceHidden | ApprovalNeeded | ConnectorToolsUnavailable>;
	readonly offer: (
		principal: BotPrincipal,
		projects: ConnectorCatalog.TurnProjects,
		side: Omit<ConnectorCatalog.TurnSide, "principal" | "turnId" | "chatId" | "botId">,
	) => Effect.Effect<Catalog, never, Database>;
	readonly release: (execution: {
		readonly turn: string;
		readonly executionNumber?: number;
	}) => Effect.Effect<void>;
	readonly described: (
		principal: BotPrincipal,
		input: { connectorId: string; tool: string; arguments: Readonly<Record<string, unknown>> },
	) =>
		| {
				revision: number;
				described: OfferedTool["described"];
				usesComputer: boolean;
				resolveApprovalTargets?: OfferedTool["resolveApprovalTargets"];
		  }
		| undefined;
	readonly listingError: (
		principal: BotPrincipal,
		connectorId: string,
	) => ConnectorToolsUnavailable | undefined;
	readonly validateArguments: (
		principal: BotPrincipal,
		connectorId: string,
		name: string,
		args: Record<string, unknown>,
	) => Effect.Effect<
		{ readonly arguments: Record<string, unknown> } | { readonly invalid: string }
	>;
	readonly searchTools: <P, T, X>(
		turn: RunsTurn<P, T>,
		approved: Approved<NoInfer<P>, X, [T], "connectors.searchTools">,
		additionalTools?: readonly CatalogEntry[],
	) => Effect.Effect<unknown, ResourceHidden, Database>;
	readonly callTool: <P, T, K, X>(
		turn: RunsTurn<P, T>,
		use: CanUseConnector<NoInfer<P>, K>,
		approved: Approved<NoInfer<P>, X, [T, K], "connectors.callTool">,
	) => Effect.Effect<unknown, ResourceHidden | ApprovalNeeded>;
}

export class Service extends Context.Service<Service, Interface>()(
	"@sugabots/core/ConnectorCalls",
) {
	declare readonly [Tier]: "process";
}

export const make = Effect.gen(function* () {
	return from(yield* ConnectorCatalog.Service);
});

export const layerNoDeps = processLayer(Layer.effect(Service, make));
export const layer = layerNoDeps.pipe(Layer.provide(ConnectorCatalog.layer));

type Catalog = Omit<ConnectorCatalog.ConnectorToolSet, "tools" | "refreshForApproval" | "close"> & {
	readonly tools: Readonly<Record<string, Omit<OfferedTool, "tool" | "resolveApprovalTargets">>>;
};

interface TurnConnectors {
	tools: Record<string, OfferedTool>;
	refreshForApproval: ConnectorCatalog.ConnectorToolSet["refreshForApproval"];
}

export function from(discovery: ConnectorCatalog.Interface): Interface {
	const turns = turnConnectorSessions<TurnConnectors>(() => ({
		tools: {},
		refreshForApproval: new Map(),
	}));
	const find = (principal: BotPrincipal, connectorId: string, name: string) => {
		const turn = turns.get(principal.turn, principal.executionNumber);
		if (!turn) return undefined;
		return Object.values(turn.state.tools).find(
			(tool) => tool.connectorId === connectorId && tool.remoteToolName === name,
		);
	};

	return Service.of({
		checkApproval: discovery.checkApproval,
		refreshApprovedTool: (running, approved) =>
			Effect.gen(function* () {
				const principal = running.principal.value;
				const binding = approved.connectorCall;
				if (
					approved.decidedBy === null ||
					!binding ||
					(principal._tag !== "BotForAsker" && principal._tag !== "AutomationRun")
				)
					return false;
				const turn = turns.get(principal.turn, principal.executionNumber);
				if (!turn) return yield* new ResourceHidden({ resource: "connector" });
				const refresh = turn.state.refreshForApproval.get(binding.connectorId);
				if (typeof refresh !== "function") return false;
				const fresh = yield* refresh(binding.tool);
				if (!fresh || !turns.isCurrent(principal.turn, turn))
					return yield* new ResourceHidden({ resource: "connector" });
				turn.state.tools = {
					...turn.state.tools,
					[connectorToolKey(fresh.handle, fresh.remoteToolName)]: fresh,
				};
				// The revision includes the server's tool definitions. A tool the server adds
				// in place of an augmentation requires a new approval.
				if (fresh.connectorRevision !== binding.revision) return yield* new ApprovalNeeded();
				return true;
			}),
		offer: (principal, projects, side) =>
			Effect.gen(function* () {
				const turn = yield* turns.acquire(principal);
				if (!turn) return emptyCatalog();
				const catalog = yield* discovery.forTurn(
					principal.workspace,
					projects,
					{
						...side,
						principal,
						turnId: principal.turn,
						chatId: principal.chat,
						botId: principal.bot,
					},
					turn.sessions,
				);
				if (!turns.isCurrent(principal.turn, turn)) {
					yield* closeTurnSessions(principal.turn, turn.sessions.close, catalog.close);
					return emptyCatalog();
				}
				turn.state.tools = catalog.tools;
				turn.state.refreshForApproval = catalog.refreshForApproval;
				turn.closeOffers = catalog.close;
				return describeCatalog(catalog);
			}),
		release: turns.release,
		described: (principal, input) => {
			const tool = find(principal, input.connectorId, input.tool);
			return (
				tool && {
					revision: tool.connectorRevision,
					described: tool.described,
					usesComputer: tool.usesComputer?.(input.arguments) ?? false,
					resolveApprovalTargets: tool.resolveApprovalTargets,
				}
			);
		},
		listingError: (principal, connectorId) => {
			const turn = turns.get(principal.turn, principal.executionNumber);
			const listing = turn?.state.refreshForApproval.get(connectorId);
			return typeof listing === "function" ? undefined : listing;
		},
		validateArguments: (principal, connectorId, name, args) =>
			Effect.promise(async () => {
				const offered = find(principal, connectorId, name);
				if (!offered) return { invalid: "This connector tool is unavailable." };
				const missing = (offered.inputSchema.required ?? []).filter(
					(key: string) => !Object.hasOwn(args, key),
				);
				if (missing.length > 0)
					return { invalid: `Missing required arguments: ${missing.join(", ")}.` };
				const checked = await safeValidateTypes({
					value: args,
					schema: asSchema(offered.tool.inputSchema),
				});
				return checked.success
					? { arguments: checked.value as Record<string, unknown> }
					: { invalid: checked.error.message };
			}),
		searchTools: (running, approved, additionalTools = []) =>
			Effect.gen(function* () {
				const turn = turns.get(running.turn.value, running.execution);
				if (!turn) {
					return yield* new ResourceHidden({ resource: "connector" });
				}
				const available = yield* filterAvailableConnectorTools(running.principal, turn.state.tools);
				const catalog = [...buildCatalog(available, {}), ...additionalTools];
				return searchOfferedTools(catalog, approved.input.query);
			}),
		callTool: (turn, use, approved) =>
			Effect.gen(function* () {
				const acting = turn.principal.value;
				const call = approved.call.value;
				const approvedTool = approved.connectorCall;
				const offered =
					acting._tag === "BotForAsker" || acting._tag === "AutomationRun"
						? find(acting, use.reach.connector.value, use.tool)
						: undefined;
				const execute = offered?.tool.execute;
				if (
					!execute ||
					approvedTool?.connectorId !== use.reach.connector.value ||
					approvedTool.tool !== use.tool ||
					approvedTool.revision !== use.reach.revision ||
					offered.connectorRevision !== use.reach.revision ||
					call.kind !== "toolCall"
				)
					return yield* new ResourceHidden({ resource: "connector" });
				if (
					approved.decidedBy !== null &&
					offered.usesComputer?.(approved.input.arguments) &&
					!approved.computer
				) {
					return yield* new ApprovalNeeded();
				}
				const context = withComputerApproval(
					withRecordedCall(undefined, call.toolCall, approved.resolvedTargets),
					approved.computer,
				);
				return yield* Effect.tryPromise({
					try: async (signal) =>
						execute(approvedTool.arguments, {
							toolCallId: approved.sdkToolCallId ?? call.toolCall,
							messages: [],
							abortSignal: signal,
							context,
						}),
					catch: (cause) => cause,
				}).pipe(
					Effect.catch((cause) =>
						cause instanceof ApprovalNeeded ? Effect.fail(cause) : Effect.die(cause),
					),
				);
			}),
	});
}

function describeCatalog({
	tools,
	refreshForApproval: _refresh,
	close: _,
	...catalog
}: ConnectorCatalog.ConnectorToolSet): Catalog {
	return {
		...catalog,
		tools: Object.fromEntries(
			Object.entries(tools).map(
				([key, { tool: _, resolveApprovalTargets: _resolve, ...description }]) => [
					key,
					description,
				],
			),
		),
	};
}

/** No tools, made new for each caller, since the catalog's lists can be changed. */
const emptyCatalog = (): Catalog => ({
	tools: {},
	unavailable: [],
	signInExpired: [],
	instructions: {},
	addable: [],
	fromProjectAndBot: false,
});
