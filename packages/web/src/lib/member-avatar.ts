import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** Drawn at twice the displayed size so it stays sharp on high-density screens. */
const GRAVATAR_PIXEL_RATIO = 2;

/**
 * Avatars up to this many CSS pixels all ask Gravatar for the same image, so a
 * member's image is downloaded once however many sizes the page shows it at.
 */
const LARGEST_SHARED_GRAVATAR_PX = 64;

/**
 * gravatarUrl returns the address of `email`'s Gravatar image, sharp when shown
 * at `size` CSS pixels. The address is the same for every `size` up to
 * `LARGEST_SHARED_GRAVATAR_PX`. It answers 404 when `email` has no Gravatar,
 * rather than serving a generated placeholder.
 */
export function gravatarUrl(email: string, size = LARGEST_SHARED_GRAVATAR_PX): string {
	// Not `crypto.subtle`: browsers leave it undefined on pages served over plain HTTP.
	const hash = bytesToHex(sha256(utf8ToBytes(email.trim().toLowerCase())));
	const requestedPx = Math.max(size, LARGEST_SHARED_GRAVATAR_PX) * GRAVATAR_PIXEL_RATIO;
	return `https://gravatar.com/avatar/${hash}?s=${requestedPx}&d=404`;
}

export function memberInitials(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	const first = parts[0] ?? "?";
	const last = parts.length > 1 ? (parts[parts.length - 1] ?? "") : "";
	return (last ? first.slice(0, 1) + last.slice(0, 1) : first.slice(0, 2)).toUpperCase();
}
