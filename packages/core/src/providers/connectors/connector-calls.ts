export * as ConnectorCalls from "./connector-calls.ts";

import { safeValidateTypes } from "@ai-sdk/provider-utils";
import { connectorToolKey } from "@sugabots/contracts";
import type { ConnectorToolsUnavailable } from "@sugabots/contracts/errors/connectors";
import { ApprovalNeeded, ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { userText } from "@sugabots/errors";
import { asSchema } from "ai";
import { Context, Duration, Effect, Layer, Option } from "effect";
import { ComputerCallContext } from "../../chats/tools/computer/tools.ts";
import { ConnectorCatalog, type OfferedTool } from "../../chats/tools/connector-catalog.ts";
import { ExternalChangeUncertain, ToolCallError, ToolFailure } from "../../chats/tools/failed.ts";
import { withRecordedCall } from "../../chats/tools/recorded-call.ts";
import { buildCatalog } from "../../chats/tools/tool-search/catalog.ts";
import { searchOfferedTools } from "../../chats/tools/tool-search/tool.ts";
import type { Database } from "../../database/database.ts";
import type { BotPrincipal } from "../../principal.ts";
import type { Approved } from "../../proofs/approved.ts";
import {
	type CanUseConnector,
	filterAvailableConnectorTools,
} from "../../proofs/can-use-connector.ts";
import { currentComputerForConnectorCall } from "../../proofs/connector-call.ts";
import type { RunsTurn } from "../../proofs/runs-turn.ts";
import { processLayer, Tier } from "../../tiers.ts";
import { failureDiagnostic } from "../failure-diagnostic.ts";
import { ConnectorCallNotMade } from "./call-not-made.ts";
import { type ConnectorSessions, connectorSessions } from "./connector-sessions.ts";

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

export const make = Effect.map(ConnectorCatalog.Service, from);

export const layerNoDeps = processLayer(Layer.effect(Service, make));
export const layer = layerNoDeps.pipe(Layer.provide(ConnectorCatalog.layer));

type Catalog = Omit<ConnectorCatalog.ConnectorToolSet, "tools" | "refreshForApproval" | "close"> & {
	readonly tools: Readonly<Record<string, Omit<OfferedTool, "tool" | "resolveApprovalTargets">>>;
};

interface TurnConnectors {
	readonly executionNumber: number;
	readonly sessions: ConnectorSessions;
	tools: Record<string, OfferedTool>;
	refreshForApproval: ConnectorCatalog.ConnectorToolSet["refreshForApproval"];
	close: () => Promise<void>;
}

export function from(discovery: ConnectorCatalog.Interface): Interface {
	const turns = new Map<string, TurnConnectors>();
	const find = (principal: BotPrincipal, connectorId: string, name: string) => {
		const turn = turns.get(principal.turn);
		if (turn?.executionNumber !== principal.executionNumber) return undefined;
		return Object.values(turn.tools).find(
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
				const turn = turns.get(principal.turn);
				if (turn?.executionNumber !== principal.executionNumber)
					return yield* new ResourceHidden({ resource: "connector" });
				const refresh = turn.refreshForApproval.get(binding.connectorId);
				if (typeof refresh !== "function") return false;
				const fresh = yield* refresh(binding.tool);
				if (!fresh || turns.get(principal.turn) !== turn)
					return yield* new ResourceHidden({ resource: "connector" });
				turn.tools = {
					...turn.tools,
					[connectorToolKey(fresh.handle, fresh.remoteToolName)]: fresh,
				};
				// The revision includes the server's tool definitions. A tool the server adds
				// in place of an augmentation requires a new approval.
				if (fresh.connectorRevision !== binding.revision) return yield* new ApprovalNeeded();
				return true;
			}),
		offer: (principal, projects, side) =>
			Effect.gen(function* () {
				let turn = turns.get(principal.turn);
				if (turn && turn.executionNumber > principal.executionNumber) return emptyCatalog();
				if (turn?.executionNumber !== principal.executionNumber) {
					const previous = turn;
					turn = {
						executionNumber: principal.executionNumber,
						sessions: connectorSessions(),
						tools: {},
						refreshForApproval: new Map(),
						close: async () => {},
					};
					turns.set(principal.turn, turn);
					if (previous) yield* closeTurnSessions(principal.turn, previous);
				}
				if (turns.get(principal.turn) !== turn) return emptyCatalog();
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
				if (turns.get(principal.turn) !== turn) {
					yield* closeTurnSessions(principal.turn, { ...turn, close: catalog.close });
					return emptyCatalog();
				}
				turn.tools = catalog.tools;
				turn.refreshForApproval = catalog.refreshForApproval;
				turn.close = catalog.close;
				return describeCatalog(catalog);
			}),
		release: ({ turn: turnId, executionNumber }) =>
			Effect.suspend(() => {
				const turn = turns.get(turnId);
				if (!turn || (executionNumber !== undefined && turn.executionNumber > executionNumber))
					return Effect.void;
				turns.delete(turnId);
				return closeTurnSessions(turnId, turn);
			}),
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
			const turn = turns.get(principal.turn);
			if (turn?.executionNumber !== principal.executionNumber) return undefined;
			const listing = turn.refreshForApproval.get(connectorId);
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
		searchTools: (running, approved) =>
			Effect.gen(function* () {
				const turn = turns.get(running.turn.value);
				if (!turn || turn.executionNumber !== running.execution) {
					return yield* new ResourceHidden({ resource: "connector" });
				}
				const available = yield* filterAvailableConnectorTools(running.principal, turn.tools);
				return searchOfferedTools(buildCatalog(available, {}), approved.input.query);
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
				const usesComputer = offered.usesComputer?.(approved.input.arguments);
				if (approved.decidedBy !== null && usesComputer && !approved.computer) {
					return yield* new ApprovalNeeded();
				}
				const recorded = withRecordedCall(undefined, call.toolCall, approved.resolvedTargets);
				const context = usesComputer
					? new ComputerCallContext(
							recorded,
							approved.computer,
							currentComputerForConnectorCall(turn, use),
						)
					: recorded;
				const failure = () =>
					use.writeOrDelete
						? new ExternalChangeUncertain()
						: new ToolCallError({
								userMessage: userText`The connector call failed. Check the service and its sign-in before trying again.`,
							});
				// Members are told little of a failure, so the logs say which call it was.
				const identified = Effect.annotateLogs({
					referenceId: call.toolCall,
					turnId: turn.turn.value,
					connectorId: use.reach.connector.value,
					tool: use.tool,
				});
				const output = yield* Effect.tryPromise({
					try: async (signal) =>
						execute(approvedTool.arguments, {
							toolCallId: approved.sdkToolCallId ?? call.toolCall,
							messages: [],
							abortSignal: signal,
							context,
						}),
					catch: (cause) => cause,
				}).pipe(
					Effect.catch((cause) => {
						if (cause instanceof ApprovalNeeded) return Effect.fail(cause);
						const diagnostic = failureDiagnostic(cause);
						if (cause instanceof ConnectorCallNotMade)
							return Effect.logWarning(`A connector call was not made: ${diagnostic}`).pipe(
								identified,
								Effect.as(new ToolCallError({ userMessage: cause.userMessage })),
							);
						return Effect.logError(`A connector call failed: ${diagnostic}`).pipe(
							identified,
							Effect.as(failure()),
						);
					}),
				);
				if (output instanceof ToolFailure) {
					if (!output.changePossible || !use.writeOrDelete)
						return new ToolCallError({ userMessage: output.error });
					yield* Effect.logWarning(`A connector call may have made a change: ${output.error}`).pipe(
						identified,
					);
					return new ExternalChangeUncertain();
				}
				if (
					typeof output === "object" &&
					output !== null &&
					"isError" in output &&
					output.isError === true
				) {
					yield* Effect.logWarning("A connector's server answered a call with an error").pipe(
						identified,
					);
					return failure();
				}
				return output;
			}),
	});
}

function closeTurnSessions(turnId: string, turn: TurnConnectors) {
	return Effect.tryPromise(async () => {
		await Promise.all([turn.sessions.close(), turn.close()]);
	}).pipe(
		Effect.interruptible,
		Effect.timeoutOption(Duration.seconds(2)),
		Effect.flatMap((closed) =>
			Option.isNone(closed)
				? Effect.logWarning(`Connectors of turn ${turnId} did not close within 2 seconds`)
				: Effect.void,
		),
		Effect.catch((cause) =>
			Effect.logWarning(`Connectors of turn ${turnId} failed to close`, cause),
		),
	);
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
