import type { AvatarParts } from "@sugabots/avatars";
import type { ReactNode } from "react";
import { BotAvatar } from "@/components/bot-avatar";
import { RevealItem } from "@/components/reveal";

interface BotAsideProps {
	bot: AvatarParts;
	label: string;
	children: ReactNode;
}

/** A side note, said by a bot in its own speech bubble. */
function BotAside({ bot, label, children }: BotAsideProps) {
	return (
		<aside className="my-6 flex items-start gap-3">
			<RevealItem variant="pop" initial="hidden" whileInView="visible" viewport={{ once: true }}>
				<BotAvatar {...bot} className="mt-1" />
			</RevealItem>
			<div className="min-w-0 flex-1 rounded-3xl rounded-tl-md border border-landing-frame bg-landing-bubble px-5 py-3.5 text-sm text-landing-secondary [&>p]:my-1.5 [&>p]:leading-6">
				<p className="font-semibold text-foreground">{label}</p>
				{children}
			</div>
		</aside>
	);
}

/** Something helpful to know. */
export function Tip({ children, title = "Tip" }: { children: ReactNode; title?: string }) {
	return (
		<BotAside bot={{ color: "green", eyes: "wink" }} label={title}>
			{children}
		</BotAside>
	);
}

/** Something that loses data or locks members out if it's missed. */
export function Careful({ children, title = "Careful" }: { children: ReactNode; title?: string }) {
	return (
		<BotAside bot={{ color: "rose", eyes: "square" }} label={title}>
			{children}
		</BotAside>
	);
}
