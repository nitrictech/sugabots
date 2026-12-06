import { Schema } from "effect";
import { useState } from "react";
import { readStoredJson, writeStored } from "@/lib/browser-storage.ts";

const STORAGE_KEY = "sugabots-folded";

/**
 * Which parts of the sidebar the viewer folded away, by key, remembered on
 * this device, and the way to fold or unfold one. Everything starts unfolded.
 */
export function useFolded(): [ReadonlySet<string>, (key: string) => void] {
	const [folded, setFolded] = useState(storedFolded);
	const toggle = (key: string) => {
		// From storage, not this copy, so folds made through another copy are kept.
		const next = new Set(storedFolded());
		if (!next.delete(key)) next.add(key);
		setFolded(next);
		writeStored(STORAGE_KEY, next.size === 0 ? null : JSON.stringify([...next]));
	};
	return [folded, toggle];
}

function storedFolded(): ReadonlySet<string> {
	const stored: readonly unknown[] = readStoredJson(STORAGE_KEY, Schema.Array(Schema.Unknown), []);
	return new Set(stored.filter((key) => typeof key === "string"));
}
