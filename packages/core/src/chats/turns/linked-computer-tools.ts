import type { InputOf } from "@sugabots/contracts/operations";
import { type JSONSchema7, jsonSchema, type Tool } from "ai";
import { Effect } from "effect";
import type { OfferedLinkedComputerTool } from "../../linked-computers/tools.ts";
import { checkApproval } from "../../operations/operation.ts";
import type { Operations } from "../../operations/registry.ts";
import type { BotPrincipal } from "../../principal.ts";
import { ToolCallError } from "../tools/failed.ts";
import { recordedCallOf } from "../tools/recorded-call.ts";
import { missingArguments } from "../tools/tool-search/tool.ts";
import type { ApprovalAsked, ApprovalBinding } from "./loop-values.ts";
import { type RecordingOptions, recorded, ToolApprovalRequired } from "./tool-calls/recorded.ts";

const operation = "linkedComputers.callTool";

type Binding = Extract<ApprovalBinding, { kind: "linkedComputer" }>;

export function linkedComputerToolForStep(
	principal: BotPrincipal,
	operations: Operations.Interface,
	key: string,
	target: OfferedLinkedComputerTool,
	recording: RecordingOptions,
) {
	const binding: Binding = {
		kind: "linkedComputer",
		linkedComputerId: target.linkedComputer,
		remoteToolName: target.remoteToolName,
	};
	const { tool, approval } = linkedComputerTool(
		principal,
		operations,
		key,
		binding,
		target.inputSchema,
		recording,
	);
	return {
		tool: recorded(key, tool, {
			...recording,
			binding,
			writeOrDelete: target.writeOrDelete,
			neverReplay: true,
		}),
		approval,
	};
}

export function approvedLinkedComputerTool(
	principal: BotPrincipal,
	operations: Operations.Interface,
	key: string,
	binding: Binding,
	recording: RecordingOptions,
) {
	const { tool } = linkedComputerTool(
		principal,
		operations,
		key,
		binding,
		{ type: "object" },
		recording,
	);
	return recorded(key, tool, { ...recording, approval: { binding }, neverReplay: true });
}

function linkedComputerTool(
	principal: BotPrincipal,
	operations: Operations.Interface,
	key: string,
	binding: Binding,
	inputSchema: JSONSchema7,
	recording: RecordingOptions,
) {
	const inputOf = (args: Record<string, unknown>): InputOf<typeof operation> => ({
		linkedComputer: binding.linkedComputerId,
		key,
		tool: binding.remoteToolName,
		arguments: args,
	});
	const ask = (input: InputOf<typeof operation>) =>
		checkApproval((call) => operations[operation](principal, input, call)).pipe(
			Effect.map(
				(details): ApprovalAsked | undefined =>
					details && { ...details, tool: key, input: input.arguments, binding },
			),
		);
	const tool: Tool = {
		inputSchema: jsonSchema(inputSchema),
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
		tool,
		approval: (args: Record<string, unknown>, requireApproval: boolean) => {
			if (missingArguments(inputSchema, args).length > 0) return Effect.succeed(false as const);
			return Effect.map(ask(inputOf(args)), (asked) =>
				asked ? (asked.writeOrDelete || requireApproval ? asked : undefined) : (false as const),
			);
		},
	};
}
