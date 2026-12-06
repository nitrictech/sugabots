import { Option, Schema } from "effect";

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

/**
 * A value kept under `key` in localStorage that every component, in every
 * tab, follows: give `subscribe` and `get` to `useSyncExternalStore`. A value
 * storage refuses still holds in this tab until another tab writes one.
 */
export function createSharedStoredValue<Value extends string | null>(
	key: string,
	parse: (stored: string | null) => Value,
) {
	const listeners = new Set<() => void>();
	let current = parse(readStored(key));
	let refused = false;
	return {
		get: (): Value => current,
		set(next: Value): void {
			current = next;
			refused = !writeStored(key, next);
			for (const listener of listeners) listener();
		},
		subscribe(listener: () => void): () => void {
			if (!refused) current = parse(readStored(key));
			listeners.add(listener);
			// Fired only in the other tabs, when one writes; that value is newer than one refused here.
			function syncStorage(event: StorageEvent) {
				if (event.key !== key && event.key !== null) return;
				refused = false;
				current = parse(event.key === key ? event.newValue : readStored(key));
				listener();
			}
			window.addEventListener("storage", syncStorage);
			return () => {
				listeners.delete(listener);
				window.removeEventListener("storage", syncStorage);
			};
		},
	};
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
