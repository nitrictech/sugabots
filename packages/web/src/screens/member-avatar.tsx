import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { useMemo } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";

/** A member's face: their picture, else their Gravatar, else their initials. */
export function MemberAvatar({
	member: { name, email, image },
	size = 32,
	className,
}: {
	member: { name: string; email: string; image?: string | null };
	size?: number;
	className?: string;
}) {
	const gravatar = useMemo(() => gravatarUrl(email, size), [email, size]);
	return (
		<Avatar title={name} className={className} style={{ width: size, height: size }}>
			<AvatarImage src={image ?? gravatar} alt="" />
			{/* Sized to the face, which shadcn's fixed sizes don't cover from a sidebar's 16px to a page's 64px. */}
			<AvatarFallback
				className="bg-member-avatar font-bold text-member-avatar-foreground"
				style={{ fontSize: Math.max(9, Math.round(size * 0.34)) }}
			>
				{initials(name)}
			</AvatarFallback>
		</Avatar>
	);
}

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
function gravatarUrl(email: string, size: number): string {
	// Not `crypto.subtle`: browsers leave it undefined on pages served over plain HTTP.
	const hash = bytesToHex(sha256(utf8ToBytes(email.trim().toLowerCase())));
	const requestedPx = Math.max(size, LARGEST_SHARED_GRAVATAR_PX) * GRAVATAR_PIXEL_RATIO;
	return `https://gravatar.com/avatar/${hash}?s=${requestedPx}&d=404`;
}

function initials(name: string): string {
	const parts = name.trim().split(/\s+/).filter(Boolean);
	const first = parts[0] ?? "?";
	const last = parts.length > 1 ? (parts[parts.length - 1] ?? "") : "";
	return (last ? first.slice(0, 1) + last.slice(0, 1) : first.slice(0, 2)).toUpperCase();
}
