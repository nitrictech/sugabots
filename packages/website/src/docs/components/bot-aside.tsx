import type { AvatarParts } from "@sugabots/avatars";
import type { ReactNode } from "react";
import { BotAvatar } from "@/components/bot-avatar";
import { RevealItem } from "@/components/reveal";

interface BotAsideProps {
	bot: AvatarParts;
	/** What kind of note it is, which only its bot shows on screen: "Tip" or "Careful". */
	kind: string;
	label: string;
	children: ReactNode;
}

/** A side note, said by a bot in its own speech bubble. */
function BotAside({ bot, kind, label, children }: BotAsideProps) {
	return (
		<aside className="my-6 flex items-start gap-3">
			<RevealItem variant="pop" initial="hidden" whileInView="visible" viewport={{ once: true }}>
				<BotAvatar {...bot} className="mt-1" />
			</RevealItem>
			<div className="min-w-0 flex-1 rounded-3xl rounded-tl-md border border-landing-frame bg-landing-bubble px-5 py-3.5 text-sm text-landing-secondary [&>p]:my-1.5 [&>p]:leading-6">
				<p className="font-semibold text-foreground">
					{label !== kind && <span className="sr-only">{kind}: </span>}
					{label}
				</p>
				{children}
			</div>
		</aside>
	);
}

/** Something helpful to know. */
export function Tip({ children, title = "Tip" }: { children: ReactNode; title?: string }) {
	return (
		<BotAside bot={{ color: "green", eyes: "wink" }} kind="Tip" label={title}>
			{children}
		</BotAside>
	);
}

/** Something that loses data or locks members out if it's missed. */
export function Careful({ children, title = "Careful" }: { children: ReactNode; title?: string }) {
	return (
		<BotAside bot={{ color: "rose", eyes: "square" }} kind="Careful" label={title}>
			{children}
		</BotAside>
	);
}
