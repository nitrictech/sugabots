import type { NewMessage } from "@sugabots/contracts";
import type { BrowserContext, Route } from "playwright";

/** How long a send's answer waits, so the message's own event reaches the page first. */
const EVENT_LEAD_MILLISECONDS = 500;

/** answerChatWrites lets the showcase stage post the capture browser’s chat messages. */
export async function answerChatWrites(
	context: BrowserContext,
	stage: (args: string[]) => Promise<string>,
) {
	await context.route("**/api/chats/*/messages", async (route) => {
		const request = route.request();
		if (request.method() !== "POST") return route.continue();
		const sent = request.postDataJSON() as NewMessage;
		const chatId = new URL(request.url()).pathname.split("/").at(-2) ?? "";
		const posted = await stage(["send", chatId, sent.retryKey, sent.message]);
		await answerAfterEvent(route, posted);
	});
}

/**
 * Answers the page's send once the stage's own event, which reaches it through
 * Postgres and the server, has landed: the page drops its copy of the message
 * when this answers, so answering first makes the message vanish for a frame.
 */
async function answerAfterEvent(route: Route, body: string) {
	await new Promise((resolve) => setTimeout(resolve, EVENT_LEAD_MILLISECONDS));
	await route.fulfill({ status: 201, contentType: "application/json", body });
}
