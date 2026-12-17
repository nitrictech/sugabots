import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText, type ModelMessage, tool } from "ai";
import { Effect, Schema } from "effect";
import { chatsContracts } from "../../packages/contracts/src/operations/chats.ts";

export const startChat = chatsContracts["chats.startBriefedChat"];
const name = startChat.botLoop.tool;
export type Brief = typeof startChat.input.Type;

const tools = {
	[name]: tool({
		description: startChat.description,
		inputSchema: startChat.input.pipe(Schema.toStandardSchemaV1, Schema.toStandardJSONSchemaV1),
	}),
};

// Only this transport supplies canned responses. Read the provider's wire request so
// a missing tool offer or a missing result after recovery can't produce a success.
const model = createOpenAICompatible({
	name: "proof",
	baseURL: "https://model.invalid/v1",
	fetch: async (_url, init) => {
		const request = JSON.parse(String(init?.body));
		const last = request.messages.at(-1);
		let content = "";
		let call:
			| { id: string; type: string; function: { name: string; arguments: string } }
			| undefined;
		if (last.role === "tool") {
			const result = JSON.parse(last.content);
			content = result.status === "denied" ? "No chat started." : `Started ${result.chat.title}.`;
		} else if (last.content.startsWith("brief ") && request.tools?.[0]?.function.name === name) {
			const brief = last.content.slice(6);
			call = {
				id: "call_1",
				type: "function",
				function: { name, arguments: JSON.stringify({ title: brief.slice(0, 80), brief }) },
			};
		} else {
			if (last.content.startsWith("slow ")) {
				await new Promise<void>((resolve, reject) => {
					// One response deliberately crosses the persisted five-second wake.
					const timer = setTimeout(resolve, last.content === "slow extended" ? 6500 : 3000);
					init?.signal?.addEventListener(
						"abort",
						() => {
							clearTimeout(timer);
							console.log("Model transport interrupted");
							reject(init.signal?.reason);
						},
						{ once: true },
					);
				});
			}
			content = `Received ${last.content}`;
		}
		return Response.json({
			id: "deterministic",
			object: "chat.completion",
			created: 1,
			model: "proof",
			choices: [
				{
					index: 0,
					finish_reason: call ? "tool_calls" : "stop",
					message: { role: "assistant", content, tool_calls: call ? [call] : undefined },
				},
			],
		});
	},
})("proof");

export function requestStep(
	message: string,
	offerTool: boolean,
	previous?: { input: Brief; output: unknown; providerId: string },
) {
	return Effect.gen(function* () {
		const messages: ModelMessage[] = [{ role: "user", content: message }];
		if (previous) {
			const call = { toolName: name, toolCallId: previous.providerId };
			messages.push(
				{ role: "assistant", content: [{ type: "tool-call", ...call, input: previous.input }] },
				{
					role: "tool",
					content: [
						{
							type: "tool-result",
							...call,
							output: { type: "text", value: JSON.stringify(previous.output) },
						},
					],
				},
			);
		}
		const answer = yield* Effect.promise((signal) =>
			generateText({
				model,
				messages,
				tools: offerTool && !previous ? tools : undefined,
				maxRetries: 0,
				abortSignal: signal,
			}),
		);
		const [call] = answer.toolCalls;
		if (!call && answer.text) return { text: answer.text } as const;
		if (
			!call ||
			call.toolName !== name ||
			previous ||
			!offerTool ||
			answer.toolCalls.length !== 1
		) {
			throw new Error("Unexpected model response");
		}
		const input = yield* Schema.decodeUnknownEffect(startChat.input)(call.input);
		if (input.with !== undefined || startChat.botLoop.approval.kind !== "always") {
			throw new Error("Only a brief to this bot with approval is supported");
		}
		return { input, providerId: call.toolCallId } as const;
	});
}
