import { IS_MAC } from "@/lib/platform.ts";

/** How a shortcut's ⌘ or Ctrl is written: ⌘ on a Mac, Ctrl+ elsewhere. */
export const COMMAND_KEY = IS_MAC ? "⌘" : "Ctrl+";

/**
 * ⌘ and the key at `code` on a Mac, Ctrl and it elsewhere: by where the key
 * is, as a remote desktop's own shortcuts are.
 */
export function isCommandShortcut(event: KeyboardEvent, code: string): boolean {
	return commandAlone(event) && event.code === code;
}

/**
 * ⌘ and `key` on a Mac, Ctrl and it elsewhere: by the letter the keyboard's
 * layout puts on the key, as the shortcut is shown, such as ⌘K.
 */
export function isCommandKey(event: KeyboardEvent, key: string): boolean {
	return commandAlone(event) && event.key.toLowerCase() === key;
}

/** ⌘ on a Mac, Ctrl elsewhere, without the Shift or Alt of a different shortcut. */
function commandAlone(event: KeyboardEvent): boolean {
	return (IS_MAC ? event.metaKey : event.ctrlKey) && !event.shiftKey && !event.altKey;
}
