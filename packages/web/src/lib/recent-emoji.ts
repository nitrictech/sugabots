import { Schema } from "effect";
import { useState } from "react";
import { readStoredJson, writeStored } from "@/lib/browser-storage.ts";

const STORAGE_KEY = "sugabots-recent-emoji";

/** As many as the picker shows in a row. */
const MAX_RECENT = 9;

/**
 * The emoji last chosen in this browser, from the picker or by shortcode,
 * newest first, kept in localStorage so they last between visits. Choosing
 * one again moves it to the front. Without storage there are none.
 */
export function useRecentEmoji(): [readonly string[], (emoji: string) => void] {
	const [recent, setRecent] = useState<readonly string[]>(read);
	function remember(emoji: string) {
		setRecent(rememberEmoji(emoji));
	}
	return [recent, remember];
}

/** Records `emoji` as the one chosen last, and gives the recent emoji with it. */
export function rememberEmoji(emoji: string): readonly string[] {
	const next = [emoji, ...read().filter((used) => used !== emoji)].slice(0, MAX_RECENT);
	writeStored(STORAGE_KEY, JSON.stringify(next));
	return next;
}

function read(): readonly string[] {
	const stored: readonly unknown[] = readStoredJson(STORAGE_KEY, Schema.Array(Schema.Unknown), []);
	return stored.filter((emoji) => typeof emoji === "string").slice(0, MAX_RECENT);
}
