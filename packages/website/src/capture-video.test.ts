import type { BrowserContext, Route } from "playwright";
import { expect, it, vi } from "vitest";
import { answerChatWrites } from "../scripts/capture/chat-writes.ts";

const CHAT_ID = "0199a3a0-0000-7000-8000-000000000003";
const RETRY_KEY = "0199a3a0-0000-7000-8000-000000000004";

it("passes the browser's message retry key to the showcase", async () => {
	const handlers = new Map<string, (route: Route) => Promise<unknown>>();
	const context = {
		route: (pattern: string, handler: (route: Route) => Promise<unknown>) => {
			handlers.set(pattern, handler);
		},
	};
	const stage = vi.fn(async () => JSON.stringify({ chatId: CHAT_ID }));
	await answerChatWrites(context as unknown as BrowserContext, stage);
	const answer = handlers.get("**/api/chats/*/messages");
	if (!answer) throw new Error("No capture handler for a chat's messages");
	const fulfill = vi.fn();
	const message = "Kestrel Freight was charged twice";

	await answer({
		request: () => ({
			method: () => "POST",
			url: () => `http://localhost/api/chats/${CHAT_ID}/messages`,
			postDataJSON: () => ({ retryKey: RETRY_KEY, message }),
		}),
		fulfill,
	} as unknown as Route);

	expect(stage).toHaveBeenCalledExactlyOnceWith(["send", CHAT_ID, RETRY_KEY, message]);
	expect(fulfill).toHaveBeenCalledExactlyOnceWith({
		status: 201,
		contentType: "application/json",
		body: JSON.stringify({ chatId: CHAT_ID }),
	});
});
