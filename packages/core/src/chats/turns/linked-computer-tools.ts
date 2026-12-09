import type { InputOf } from "@sugabots/contracts/operations";
import { jsonSchema, type Tool } from "ai";
import { Effect } from "effect";
import type { OfferedLinkedComputerTool } from "../../linked-computers/tools.ts";
import { checkApproval } from "../../operations/operation.ts";
import type { Operations } from "../../operations/registry.ts";
import type { BotPrincipal } from "../../principal.ts";
import { ToolCallError } from "../tools/failed.ts";
import { recordedCallOf } from "../tools/recorded-call.ts";
import { missingArguments } from "../tools/tool-search/tool.ts";
import type { ApprovalAsked } from "./loop-values.ts";
import { type RecordingOptions, recorded, ToolApprovalRequired } from "./tool-calls/recorded.ts";
import type { StepTurn } from "./tools.ts";

const operation = "linkedComputers.callTool";
// The approval proof binds the computer and remote tool through resolved targets.
const binding = { kind: "built-in" } as const;

export function linkedComputerToolForStep(
	principal: BotPrincipal,
	operations: Operations.Interface,
	key: string,
	target: OfferedLinkedComputerTool,
	turn: StepTurn,
	recording: RecordingOptions,
) {
	const inputOf = (args: Record<string, unknown>): InputOf<typeof operation> => ({
		linkedComputer: target.linkedComputer,
		key,
		tool: target.remoteToolName,
		arguments: args,
	});
	const ask = (input: InputOf<typeof operation>) =>
		checkApproval((call) => operations[operation](principal, input, call)).pipe(
			Effect.map(
				(details): ApprovalAsked | undefined =>
					details && { ...details, tool: key, input: input.arguments, binding },
			),
		);
	const waiting = new Set(
		turn.approvals.filter((call) => call.tool === key).map((call) => call.toolCallId),
	);
	const tool: Tool = {
		inputSchema: jsonSchema(target.inputSchema),
		execute: (input, { context, abortSignal }) => {
			const callId = recordedCallOf(context);
			if (!callId) throw new Error("Linked computer tool has no recorded call");
			const decoded = inputOf(input as Record<string, unknown>);
			return recording.run(
				operations[operation](principal, decoded, { kind: "toolCall", toolCall: callId }).pipe(
					Effect.catch((error) =>
						Effect.gen(function* () {
							if (error._tag === "ApprovalNeeded") {
								const asked = yield* ask(decoded);
								if (asked)
									return yield* Effect.fail(
										new ToolApprovalRequired({ ...asked, reopenCallId: callId }),
									);
							}
							return yield* new ToolCallError({ userMessage: error.userMessage });
						}),
					),
				),
				abortSignal ? { signal: abortSignal } : undefined,
			);
		},
	};
	return {
		approval: (args: Record<string, unknown>, requireApproval: boolean) => {
			if (missingArguments(target.inputSchema, args).length > 0)
				return Effect.succeed(false as const);
			return Effect.map(ask(inputOf(args)), (asked) =>
				asked ? (asked.writeOrDelete || requireApproval ? asked : undefined) : (false as const),
			);
		},
		tool: {
			...tool,
			execute: (args, options) =>
				recorded(key, tool, {
					...recording,
					writeOrDelete: target.writeOrDelete,
					neverReplay: true,
					...(waiting.has(options.toolCallId) ? { approval: { binding } } : {}),
				}).execute?.(args, options),
		} satisfies Tool,
	};
}
