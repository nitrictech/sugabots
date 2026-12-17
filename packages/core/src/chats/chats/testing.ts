import type { AsMember } from "../../operations/chats/testing.ts";

/** Open the member’s own project before sending their first message. */
export async function startBotChat(
	chats: Pick<AsMember, "startProjectChat" | "openBot">,
	input: { botId: string; messageId: string; content: string },
) {
	return chats.startProjectChat({
		projectId: (await chats.openBot(input.botId)).projectId,
		retryKey: input.messageId,
		message: input.content,
	});
}
