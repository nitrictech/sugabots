import type { DesktopAppBridge } from "@sugabots/contracts/linked-computers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Effect } from "effect";
import { client } from "@/api.ts";
import { settingsSectionLink } from "@/lib/links.ts";

declare global {
	interface Window {
		/** There only while the page is shown in the Sugabots desktop app's window. */
		readonly sugabotsDesktop?: DesktopAppBridge;
	}
}

const linkedComputersKey = ["linked-computers"];

/** How often a list with computers in it is asked for again, to keep whether each is online current. */
const ONLINE_CHECK_INTERVAL_MS = 15_000;

/** The signed-in member's linked computers, across every workspace. */
export function useLinkedComputers() {
	return useQuery({
		queryKey: linkedComputersKey,
		queryFn: ({ signal }) => Effect.runPromise(client.api.linkedComputers.list(), { signal }),
		// Whether each is online changes as the desktop app opens and closes its link.
		// A member with none has nothing to watch; coming back to the page asks again.
		refetchOnMount: "always",
		refetchInterval: (query) => (query.state.data?.length ? ONLINE_CHECK_INTERVAL_MS : false),
	});
}

/** Forgets one of the member's linked computers; its desktop app stops linking until it's linked again. */
export function useForgetLinkedComputer() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (linkedComputer: string) =>
			Effect.runPromise(client.api.linkedComputers.forget({ params: { linkedComputer } })),
		onSuccess: () => queries.invalidateQueries({ queryKey: linkedComputersKey }),
	});
}

/**
 * Opens a linked computer's settings: on the desktop app's This computer
 * page when the page is shown in the app that links this machine as that
 * computer, and otherwise the account settings, which list them all.
 */
export function useOpenLinkedComputer(): (linkedComputer: string) => Promise<void> {
	const navigate = useNavigate();
	return async (linkedComputer) => {
		const openedInApp = await window.sugabotsDesktop
			?.openLinkedComputer(linkedComputer)
			// An app that couldn't answer leaves it to the account settings.
			.catch(() => false);
		if (!openedInApp) await navigate(settingsSectionLink("account"));
	};
}
