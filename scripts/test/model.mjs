import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { port } from "./standalone.mjs";

function requestedTool(question, messages, tools) {
	if (messages.some((message) => message.role === "tool")) return;
	const call = (name, input) =>
		tools?.some((tool) => tool.function.name === name)
			? { name, arguments: JSON.stringify(input) }
			: { name: "call_tool", arguments: JSON.stringify({ tool: name, arguments: input }) };
	if (question.includes("Plan a hike"))
		return call("start_chat", { title: "Hike", brief: "Write a packing list." });
	if (question.includes("Check the weather")) return call("notes__conditions", { trail: "Elm" });
	if (question.includes("Write a guide page"))
		return call("file_write", {
			title: "Trail guide",
			kind: "html",
			content: "<!doctype html><html><body><p>Take the north track</p></body></html>",
		});
}

/** Only the model provider is a double. Exercise the production HTTP client,
 * streamed OpenAI protocol, Effect activities and tool implementations.
 */
export async function modelProvider({ streamReply } = {}) {
	const address = await port();
	const requests = [];
	const pending = [];
	let lastMessages;
	const server = createServer(async (request, response) => {
		if (request.url === "/v1/models") {
			response.writeHead(200, { "content-type": "application/json" });
			response.end('{"data":[{"id":"gpt-4o"}]}');
			return;
		}
		if (
			request.url !== "/v1/chat/completions" ||
			request.headers.authorization !== "Bearer disposable"
		) {
			response.writeHead(403).end();
			return;
		}
		let text = "";
		try {
			for await (const part of request) text += part;
		} catch (error) {
			if (error.code === "ECONNRESET" && request.destroyed) return;
			throw error;
		}
		const { model, messages, tools } = JSON.parse(text);
		lastMessages = messages;
		const prompt = messages.findLast(
			(message) => message.role === "user" && !String(message.content).startsWith("[Turn]"),
		);
		const question = JSON.stringify(prompt?.content ?? messages.at(-1).content);
		requests.push(question);
		const id = requests.length;
		const tool = requestedTool(question, messages, tools);
		const weather =
			question.includes("Check the weather") &&
			messages.some(
				(message) =>
					message.role === "tool" && JSON.stringify(message.content).includes("north track closed"),
			);
		const result = tool
			? {
					tool_calls: [{ index: 0, id: `tool-${id}`, type: "function", function: tool }],
				}
			: { content: weather ? "Avoid the north track." : "Ready for the trail." };
		response.writeHead(200, { "content-type": "text/event-stream" });
		const chunk = (delta, finish_reason = null) =>
			response.write(
				"data: " +
					JSON.stringify({
						id: `chatcmpl-${id}`,
						model,
						created: Math.floor(Date.now() / 1000),
						object: "chat.completion.chunk",
						choices: [{ index: 0, delta, finish_reason }],
						...(finish_reason
							? { usage: { prompt_tokens: 250, completion_tokens: 11, total_tokens: 261 } }
							: {}),
					}) +
					"\n\n",
			);
		chunk({ role: "assistant" });
		if (streamReply) {
			for (const content of streamReply(id)) {
				await delay(250);
				chunk({ content });
			}
			chunk({}, "stop");
			response.end("data: [DONE]\n\n");
			return;
		}
		const finish = () => {
			chunk(result);
			chunk({}, tool ? "tool_calls" : "stop");
			response.end("data: [DONE]\n\n");
		};
		if (
			question?.includes("Wait for cancellation") ||
			(question?.includes("Crash before reply") && !requests.slice(0, -1).includes(question))
		) {
			pending.push(finish);
		} else finish();
	});
	server.listen(address, "127.0.0.1");
	await once(server, "listening");
	return {
		baseUrl: `http://127.0.0.1:${address}/v1`,
		requests,
		pending,
		get lastMessages() {
			return lastMessages;
		},
		close: () => {
			server.closeAllConnections();
			server.close();
		},
	};
}
