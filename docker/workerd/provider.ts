/**
 * A deterministic OpenAI-compatible model provider for the workerd proof of
 * concept. It replaces only the network: the model layer, the AI SDK and the
 * request ledger stay real, as in `models.recording.test.ts`.
 *
 * The lead bot's first request in a turn answers with two parallel
 * `start_chat` calls, both briefing the recipient bot; every request after a
 * tool result, and every request on the recipient's model, answers "Done.".
 * A turn whose chat asks for `SLOW_MARKER` streams each chunk after a delay.
 */

import { START_CHAT_TOOL } from "@sugabots/contracts";
import { Egress } from "@sugabots/core/providers/network/egress";
import { processLayer } from "@sugabots/core/tiers";
import { Effect, Layer } from "effect";

/** The base URL the fixture's model provider has; no other provider is reached. */
export const DETERMINISTIC_BASE_URL = "https://deterministic.models.invalid/v1";

/** The lead bot's model: the one that calls `start_chat`. */
export const LEAD_MODEL = "deterministic-lead";
/** The recipient bot's model: it only ever answers `FINAL_TEXT`. */
export const RECIPIENT_MODEL = "deterministic-recipient";

/** The recipient bot's handle, as the `start_chat` calls address it. */
export const RECIPIENT_HANDLE = "recipient";

export const FINAL_TEXT = "Done.";

/** A message containing this makes every response in its chat stream slowly. */
export const SLOW_MARKER = "[slow]";
export const SLOW_CHUNK_DELAY_MS = 1_000;

/** The two `start_chat` calls the lead makes, by SDK tool call id. Allow the first, deny the second. */
export const START_CHAT_CALLS = {
	allowed: {
		id: "call_allowed",
		title: "Allowed brief",
		brief: "Reply to this allowed brief.",
	},
	denied: {
		id: "call_denied",
		title: "Denied brief",
		brief: "Reply to this denied brief.",
	},
} as const;

/** The usage each kind of response reports, as the ledger should record it. */
export const USAGE = {
	toolCalls: { prompt_tokens: 100, completion_tokens: 20 },
	finalText: { prompt_tokens: 120, completion_tokens: 2 },
} as const;

/** `Egress.layer` with its model provider clients replaced by the deterministic provider. */
export const providerLayer = processLayer(
	Layer.effect(
		Egress.Service,
		Effect.map(Egress.make, (egress) => ({
			...egress,
			providers: { for: deterministicClient },
		})),
	),
);

function deterministicClient(endpoint: { baseUrl: string }): Egress.EgressHttpClient {
	return async (input, init) => {
		if (endpoint.baseUrl !== DETERMINISTIC_BASE_URL) {
			throw new Error(`The deterministic egress refuses provider ${endpoint.baseUrl}`);
		}
		const url = input instanceof Request ? input.url : input.toString();
		if (url !== `${DETERMINISTIC_BASE_URL}/chat/completions`) {
			return new Response(`The deterministic provider does not serve ${url}`, { status: 404 });
		}
		const body = JSON.parse(String(init?.body)) as ChatCompletionRequest;
		const chunks = answer(body);
		if (typeof chunks === "string") return new Response(chunks, { status: 400 });
		const slow = body.messages.some((message) => textOf(message.content).includes(SLOW_MARKER));
		return new Response(eventStream(chunks, slow ? SLOW_CHUNK_DELAY_MS : 0, init?.signal), {
			headers: { "content-type": "text/event-stream" },
		});
	};
}

interface ChatCompletionRequest {
	model: string;
	messages: ReadonlyArray<{ role: string; content?: unknown }>;
	tools?: ReadonlyArray<{ function?: { name?: string } }>;
}

/** The chunks answering `body`, or why it has no answer. */
function answer(body: ChatCompletionRequest): string[] | string {
	if (body.model === RECIPIENT_MODEL) return finalText();
	if (body.model !== LEAD_MODEL) return `The deterministic provider has no model ${body.model}`;
	if (body.messages.some((message) => message.role === "tool")) return finalText();
	const offersStartChat = body.tools?.some((tool) => tool.function?.name === START_CHAT_TOOL);
	if (!offersStartChat) return `The lead's request did not offer ${START_CHAT_TOOL}`;
	return startChatCalls();
}

function finalText() {
	return streamed({ content: FINAL_TEXT }, "stop", USAGE.finalText);
}

function startChatCalls() {
	const calls = [START_CHAT_CALLS.allowed, START_CHAT_CALLS.denied].map(
		({ id, title, brief }, index) => ({
			index,
			id,
			type: "function",
			function: {
				name: START_CHAT_TOOL,
				arguments: JSON.stringify({ title, brief, with: `@${RECIPIENT_HANDLE}` }),
			},
		}),
	);
	return streamed({ tool_calls: calls }, "tool_calls", USAGE.toolCalls);
}

/** An OpenAI chat completion's server-sent events, as the API streams one. */
function streamed(
	delta: Record<string, unknown>,
	finishReason: string,
	usage: { prompt_tokens: number; completion_tokens: number },
): string[] {
	const chunk = (fields: Record<string, unknown>) =>
		`data: ${JSON.stringify({ id: "deterministic", object: "chat.completion.chunk", created: 0, model: "deterministic", ...fields })}\n\n`;
	return [
		chunk({ choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] }),
		chunk({ choices: [{ index: 0, delta: {}, finish_reason: finishReason }] }),
		chunk({
			choices: [],
			usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens },
		}),
		"data: [DONE]\n\n",
	];
}

function eventStream(chunks: readonly string[], delayMs: number, signal?: AbortSignal | null) {
	const encoder = new TextEncoder();
	const pending = [...chunks];
	return new ReadableStream<Uint8Array>({
		start(controller) {
			signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
		},
		async pull(controller) {
			if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs));
			if (signal?.aborted) return;
			const next = pending.shift();
			if (next === undefined) return controller.close();
			controller.enqueue(encoder.encode(next));
		},
	});
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part: { text?: unknown }) => (typeof part.text === "string" ? part.text : ""))
		.join("");
}
