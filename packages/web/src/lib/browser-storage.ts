import { Option, Schema } from "effect";

/*
 * Reading and writing small values in this browser's storage. The browser can
 * turn storage off, or fill it, and then every access throws: here a read
 * finds nothing and a write is dropped, so the app works as if nothing was
 * ever kept, and each caller decides what holds in memory meanwhile.
 */

/** `localStorage` lasts between visits; `sessionStorage` lasts while the tab is open. */
export type BrowserStorage = "localStorage" | "sessionStorage";

/** The text kept under `key`, or null when there's none or storage is off. */
export function readStored(key: string, storage: BrowserStorage = "localStorage"): string | null {
	try {
		return window[storage].getItem(key);
	} catch {
		return null;
	}
}

/**
 * The JSON kept under `key`, decoded by `schema`, or `fallback` when there's
 * none, storage is off, or what's kept no longer decodes.
 */
export function readStoredJson<S extends Schema.Decoder<unknown>, Fallback>(
	key: string,
	schema: S,
	fallback: Fallback,
	storage: BrowserStorage = "localStorage",
): S["Type"] | Fallback {
	const text = readStored(key, storage);
	if (text === null) return fallback;
	return Option.getOrElse(
		Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text),
		() => fallback,
	);
}

/** Keeps `text` under `key`, or removes the key for null. False when storage is off or full. */
export function writeStored(
	key: string,
	text: string | null,
	storage: BrowserStorage = "localStorage",
): boolean {
	try {
		if (text === null) window[storage].removeItem(key);
		else window[storage].setItem(key, text);
		return true;
	} catch {
		return false;
	}
}
