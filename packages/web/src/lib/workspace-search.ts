import { MAX_SEARCH_CHARACTERS, MIN_SEARCH_CHARACTERS } from "@sugabots/contracts/workspace-search";
import { queryOptions, skipToken } from "@tanstack/react-query";
import { Effect } from "effect";
import { useEffect, useState } from "react";
import { client } from "@/api.ts";

/** How long typing must pause before what is typed is searched for. */
const TYPING_PAUSE_MS = 150;

/**
 * What the workspace `workspaceId` holds that `query` finds, through
 * `workspaces.search`; nothing is asked of a query too short or too long. A
 * search typed past is cancelled, and its results stay in view until the next
 * one's arrive.
 */
export function workspaceSearchQuery(workspaceId: string | undefined, query: string) {
	return queryOptions({
		queryKey: ["workspace-search", workspaceId, query] as const,
		meta: { discardOnAccessDenied: true },
		queryFn:
			workspaceId && query.length >= MIN_SEARCH_CHARACTERS && query.length <= MAX_SEARCH_CHARACTERS
				? ({ signal }) =>
						Effect.runPromise(
							client.api.workspaces.search({
								params: { workspace: workspaceId },
								payload: { query },
							}),
							{ signal },
						)
				: skipToken,
		// Not `keepPreviousData` itself: a function of its own for each search makes the query ask it
		// again, not keep what it showed, so resetting the searches, as reach changing does, clears that.
		placeholderData: (previous) => previous,
		staleTime: 30_000,
	});
}

/** `typed`, once typing has paused on it, so a search is sent for what was meant, not each key. */
export function useTypingPaused(typed: string): string {
	const [paused, setPaused] = useState(typed);
	useEffect(() => {
		const timer = setTimeout(() => setPaused(typed), TYPING_PAUSE_MS);
		return () => clearTimeout(timer);
	}, [typed]);
	return paused;
}
