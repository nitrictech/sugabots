import type { Bot } from "@sugabots/contracts";
import { Monitor } from "lucide-react";
import { useComputerGap } from "@/lib/computer-providers.ts";
import { useDesktopInUse } from "@/lib/desktop.ts";
import { LiveDot } from "@/screens/live-dot.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";

/**
 * Opens the computer from a phone's chat header when there is no Resolve menu.
 * A pulsing dot marks a desktop the bot is using. Without a computer, the same
 * button opens the setup instructions.
 */
export function ChatComputer({
	bot,
	chatId,
	onOpen,
}: {
	bot: Bot;
	/** The chat the bot's desktop is watched from. */
	chatId: string;
	onOpen: () => void;
}) {
	const hasComputer = useComputerGap({ bot }) === null;
	const inUse = useDesktopInUse(chatId, bot.id) && hasComputer;
	return (
		<IconButton
			label={inUse ? `${bot.name} is using the computer. Open its desktop` : "Computer"}
			floatsOnPhone
			onClick={onOpen}
			className="relative md:hidden"
		>
			<Monitor aria-hidden strokeWidth={1.75} />
			{inUse && (
				<span className="absolute top-1.5 end-1.5">
					<LiveDot />
				</span>
			)}
		</IconButton>
	);
}
