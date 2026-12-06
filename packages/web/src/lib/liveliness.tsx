import {
	defaultLiveliness,
	type Liveliness,
	LivelinessContext,
	livelinessLevels,
} from "@sugabots/avatars";
import { type ReactNode, useSyncExternalStore } from "react";
import { readStored, writeStored } from "@/lib/browser-storage.ts";

/*
 * How much bots' faces move, as the viewer chose in settings. It's kept in
 * this browser, so each browser remembers its own choice; every use of it,
 * in any tab, sees a change at once.
 */

const KEY = "sugabots-liveliness";

/** The viewer's chosen liveliness, and what changes it. */
export function useLivelinessChoice(): [Liveliness, (next: Liveliness) => void] {
	return [useSyncExternalStore(subscribe, currentLiveliness), choose];
}

/** Gives every bot face inside it the viewer's chosen liveliness. */
export function LivelinessProvider({ children }: { children: ReactNode }) {
	const [liveliness] = useLivelinessChoice();
	return <LivelinessContext value={liveliness}>{children}</LivelinessContext>;
}

/** The last choice storage refused, which still holds in this tab. */
let unstored: Liveliness | undefined;
const listeners = new Set<() => void>();

function choose(next: Liveliness): void {
	unstored = writeStored(KEY, next) ? undefined : next;
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	// Fired in the other tabs when one of them writes storage; a change to another key reads the same.
	window.addEventListener("storage", listener);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", listener);
	};
}

function currentLiveliness(): Liveliness {
	if (unstored) return unstored;
	const stored = readStored(KEY);
	return livelinessLevels.find((level) => level === stored) ?? defaultLiveliness;
}
