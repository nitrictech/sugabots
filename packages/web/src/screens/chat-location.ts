import type { BotParticipant, ChatDetails } from "@sugabots/contracts";
import type { ChatLocation } from "@/lib/chats.ts";

/**
 * The bot that normally answers in the chat: the project's lead or the run's bot. Undefined until the chat lists it.
 */
export function leadOf(
	place: ChatLocation,
	details: Pick<ChatDetails, "participants" | "projectBots" | "automationRun">,
): BotParticipant | undefined {
	if (details.automationRun) {
		return details.projectBots.find(({ id }) => id === details.automationRun?.botId);
	}
	const leadId = "project" in place ? place.project.leadBotId : place.bot.id;
	return [...details.projectBots, ...details.participants].find(
		(participant): participant is BotParticipant =>
			participant.kind === "bot" && participant.id === leadId,
	);
}
