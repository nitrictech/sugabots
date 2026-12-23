import { useMemo } from "react";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";

/** A member's face: their picture, else their Gravatar, else their initials. */
export function MemberAvatar({
	member: { name, email, image },
	size = 32,
	className,
	decorative = false,
}: {
	member: { name: string; email: string; image?: string | null };
	size?: number;
	className?: string;
	/** The surrounding control already names the member or supplies its own tooltip. */
	decorative?: boolean;
}) {
	const gravatar = useMemo(() => gravatarUrl(email, size), [email, size]);
	return (
		<Avatar
			aria-hidden={decorative || undefined}
			title={decorative ? undefined : name}
			className={className}
			style={{ width: size, height: size }}
		>
			<AvatarImage src={image ?? gravatar} alt="" />
			{/* Sized to the face, which shadcn's fixed sizes don't cover from a sidebar's 16px to a page's 64px. */}
			<AvatarFallback
				className="bg-muted font-bold text-muted-foreground"
				style={{ fontSize: Math.max(9, Math.round(size * 0.34)) }}
			>
				{memberInitials(name)}
			</AvatarFallback>
		</Avatar>
	);
}
