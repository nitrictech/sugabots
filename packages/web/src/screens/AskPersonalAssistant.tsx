import { Link, useParams } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { ownAssistants, useBots } from "@/lib/bots.ts";
import { askAssistantLink } from "@/lib/links.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemMedia,
	ItemTitle,
} from "@/ui/item.tsx";

/**
 * Asking the member's Personal Assistant to do something with them rather than
 * doing it by hand: opens its chat with `prompt` already written in the box,
 * for them to add to and send. Shows nothing for a member with no Personal
 * Assistant.
 */
export function AskPersonalAssistant({ prompt }: { prompt: string }) {
	const { workspace } = useParams({ from: "/$workspace" });
	const { bots } = useBots();
	const [assistant] = ownAssistants(bots);
	if (!assistant) return null;
	return (
		<Item variant="muted" render={<Link {...askAssistantLink(workspace, prompt)} />}>
			<ItemMedia>
				<BotAvatar color={assistant.color} eyes={assistant.eyes} shape={assistant.shape} />
			</ItemMedia>
			<ItemContent>
				<ItemTitle>Ask {assistant.name}</ItemTitle>
				<ItemDescription>{prompt}</ItemDescription>
			</ItemContent>
			<ItemActions>
				<ChevronRight />
			</ItemActions>
		</Item>
	);
}
