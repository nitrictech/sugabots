import { Bot as BotIcon, Pin, PinOff } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { botLabel } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { isOwnAssistant, ownAssistants, useBots, usePinBot } from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botLink } from "@/lib/links.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";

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

	function row(bot: Bot) {
		return (
			<BotRow
				key={bot.id}
				bot={bot}
				onPin={(pinned) => pin.mutate({ botId: bot.id, pinned })}
				pinning={pin.isPending && pin.variables?.botId === bot.id}
			/>
		);
	}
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
				<DirectoryGroup heading="Yours">{assistants.map(row)}</DirectoryGroup>
			)}
			{!isPending && !error && assistants.length > 0 && rest.length === 0 ? (
				<EmptyState title="No other bots yet">
					{newBot.start && "Use New bot to make one."}
				</EmptyState>
			) : (
				rest.length > 0 && (
					<DirectoryGroup heading="In this workspace">{rest.map(row)}</DirectoryGroup>
				)
			)}
			{newBot.dialog}
		</DirectoryPage>
	);
}

function BotRow({
	bot,
	onPin,
	pinning = false,
}: {
	bot: Bot;
	onPin: (pinned: boolean) => void;
	pinning?: boolean;
}) {
	return (
		<DirectoryRow
			icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />}
			render={<Link {...botLink(bot)} />}
			name={botLabel(bot)}
			details={
				bot.assistant
					? "Your Personal Assistant"
					: (bot.visibility !== "public" || bot.description) && (
							<SpacedText
								parts={[
									bot.visibility === "personal"
										? "Personal"
										: bot.visibility === "draft"
											? "Unpublished"
											: bot.visibility === "private" && "Restricted",
									bot.description,
								]}
							/>
						)
			}
			actions={
				bot.deleted || !bot.permissions.talk ? null : (
					<IconButton
						label={bot.pinned ? `Unpin ${bot.name}` : `Pin ${bot.name}`}
						size="icon-sm"
						disabled={pinning}
						onClick={() => onPin(!bot.pinned)}
					>
						{bot.pinned ? <PinOff /> : <Pin />}
					</IconButton>
				)
			}
		/>
	);
}
