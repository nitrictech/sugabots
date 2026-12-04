import type { Bot } from "@sugabots/contracts";
import type { SuggestionBy } from "@sugabots/contracts/live-document";
import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback } from "react";
import { botsQuery } from "@/lib/bots.ts";
import { useMemberships, useWorkspace } from "@/lib/workspace.ts";

type SuggestionAuthorDetails = {
	name: string;
	avatar?: Pick<Bot, "color" | "eyes" | "shape">;
};

const unknownBotAvatar = { color: "ice", eyes: "pill", shape: "circle" } as const;

function savedAuthor(by: SuggestionBy | undefined): SuggestionAuthorDetails {
	return {
		name: by?.name ?? "Someone",
		avatar: by?.kind === "bot" ? unknownBotAvatar : undefined,
	};
}

/** Who made a suggestion, as the editor shows them; outside a workspace, as the suggestion saved them. */
export const SuggestionAuthor = createContext(savedAuthor);

/**
 * Names a suggestion's author, and gives a bot's face, from the workspace
 * roster, keeping the saved name, and a plain bot face, once they leave it.
 */
export function useWorkspaceSuggestionAuthors() {
	const { workspace } = useWorkspace();
	const { data: bots } = useQuery(botsQuery(workspace?.id));
	const { data: memberships } = useMemberships(workspace?.id);
	return useCallback(
		(by: SuggestionBy | undefined): SuggestionAuthorDetails => {
			if (!by) return savedAuthor(by);
			if (by.kind === "bot") {
				const bot = bots?.find((bot) => bot.id === by.botId);
				return bot ? { name: bot.name, avatar: bot } : savedAuthor(by);
			}
			return {
				name: memberships?.find(({ member }) => member.id === by.memberId)?.member.name ?? by.name,
			};
		},
		[bots, memberships],
	);
}
