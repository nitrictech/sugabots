import { Bot as BotIcon, Pin, PinOff } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { botLabel } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { isOwnAssistant, ownAssistants, useBots, usePinBot, whoseBot } from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botLink, botSettingsLink } from "@/lib/links.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * Every bot the member reaches: their Personal Assistants, oldest first, if
 * they have any, then the public bots, the
 * private ones they are a member of and their own personal ones, each opening
 * the bot, with a pin that puts it in the sidebar or takes it out. A + makes
 * another bot.
 */
export function BotsDirectory() {
	const { bots: reachable, isPending, error } = useBots();
	const pin = usePinBot();
	const newBot = useNewBot();
	const bots = reachable ?? [];
	const empty = !isPending && !error && bots.length === 0;
	const assistants = ownAssistants(bots);
	const rest = bots.filter((bot) => !isOwnAssistant(bot));
	return (
		<DirectoryPage
			title="Bots"
			loading={isPending}
			place={{ kind: "homeChild" }}
			empty={
				empty && {
					title: "No bots yet",
					icon: <BotIcon />,
					description: newBot.start ? "Create a bot to start chatting." : undefined,
				}
			}
			add={newBot.start && { label: "New bot", onClick: newBot.start }}
		>
			{error ? <Alert variant="destructive">{failureMessage(error)}</Alert> : null}
			{pin.error ? <Alert variant="destructive">{failureMessage(pin.error)}</Alert> : null}
			{!isPending && !error && assistants.length > 0 && (
				<DirectoryGroup heading="Yours">
					{assistants.map((bot) => (
						<BotRow key={bot.id} bot={bot} />
					))}
				</DirectoryGroup>
			)}
			{!isPending && !error && assistants.length > 0 && rest.length === 0 ? (
				<EmptyState title="No other bots yet">
					{newBot.start && "Use New bot to make one."}
				</EmptyState>
			) : (
				rest.length > 0 && (
					<DirectoryGroup heading="In this workspace">
						{rest.map((bot) => (
							<BotRow
								key={bot.id}
								bot={bot}
								onPin={(pinned) => pin.mutate({ botId: bot.id, pinned })}
								pinning={pin.isPending && pin.variables?.botId === bot.id}
							/>
						))}
					</DirectoryGroup>
				)
			)}
			{newBot.dialog}
		</DirectoryPage>
	);
}

/**
 * A bot in the directory: its face, name and what it's for, with its pin.
 * The name opens the bot, or, for someone else's personal bot an
 * administrator only sees listed, its settings; the pin sits beside it, so no
 * button is inside a link.
 */
function BotRow({
	bot,
	onPin,
	pinning = false,
}: {
	bot: Bot;
	/** Pins or unpins it; absent for a Personal Assistant, which is always at the sidebar's top. */
	onPin?: (pinned: boolean) => void;
	pinning?: boolean;
}) {
	const usable = bot.permissions.talk || (bot.deleted && bot.permissions.resources.readHistory);
	const link = usable
		? botLink(bot)
		: bot.permissions.resources.openSettings
			? botSettingsLink(bot)
			: undefined;
	return (
		<DirectoryRow
			icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />}
			render={link ? <Link {...link} /> : undefined}
			name={botLabel(bot)}
			details={
				bot.assistant
					? usable
						? "Your Personal Assistant"
						: whoseBot(bot, "Personal Assistant")
					: (bot.visibility !== "public" || bot.description) && (
							<SpacedText
								parts={[
									bot.visibility === "personal"
										? usable
											? "Personal"
											: whoseBot(bot, "personal bot")
										: bot.visibility === "private" && "Private",
									bot.description,
								]}
							/>
						)
			}
			actions={
				!usable || bot.deleted ? null : onPin ? (
					<IconButton
						label={bot.pinned ? `Unpin ${bot.name}` : `Pin ${bot.name}`}
						size="icon-sm"
						disabled={pinning}
						onClick={() => onPin(!bot.pinned)}
					>
						{bot.pinned ? <PinOff /> : <Pin />}
					</IconButton>
				) : (
					<Text tone="muted" size="xs">
						Always pinned
					</Text>
				)
			}
		/>
	);
}
