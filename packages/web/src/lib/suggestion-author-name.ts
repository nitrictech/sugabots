import type { SuggestionBy } from "@sugabots/contracts/live-document";
import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback } from "react";
import { botsQuery } from "@/lib/bots.ts";
import { useMemberships, useWorkspace } from "@/lib/workspace.ts";

const savedName = (by: SuggestionBy | undefined) => by?.name ?? "Someone";

export const SuggestionAuthorName = createContext(savedName);

/** Names a suggestion's author from the workspace roster, retaining their saved name if they leave. */
export function useWorkspaceSuggestionNames() {
	const { workspace } = useWorkspace();
	const { data: bots } = useQuery(botsQuery(workspace?.id));
	const { data: memberships } = useMemberships(workspace?.id);
	return useCallback(
		(by: SuggestionBy | undefined) => {
			if (!by) return savedName(by);
			if (by.kind === "bot") return bots?.find((bot) => bot.id === by.botId)?.name ?? by.name;
			return memberships?.find(({ member }) => member.id === by.memberId)?.member.name ?? by.name;
		},
		[bots, memberships],
	);
}
