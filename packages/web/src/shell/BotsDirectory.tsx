import { type Bot, botLabel } from "@sugabots/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { Pin, PinOff, Plus } from "lucide-react";
import {
	isOwnAssistant,
	ownAssistants,
	useBots,
	useCreateAssistant,
	usePinBot,
	whoseBot,
} from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botLink, botSettingsLink } from "@/lib/links.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { DirectoryBody, Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";

/**
 * Every bot the member reaches: their Personal Assistants, oldest first, if
 * they have any, with a + that makes them one, then the Shared bots, the
 * restricted ones they can still use and their own personal ones, each opening
 * the bot, with a pin that puts it in the sidebar or takes it out. A + makes
 * another bot.
 */
export function BotsDirectory() {
	const { bots: reachable, isPending, error } = useBots();
	const pin = usePinBot();
	const newBot = useNewBot();
	const newAssistant = useNewAssistant();
	const bots = reachable ?? [];
	const assistants = ownAssistants(bots);
	const rest = bots.filter((bot) => !isOwnAssistant(bot));
	return (
		<Page
			title="Bots"
			place={{ kind: "tab" }}
			actions={
				newBot.start && (
					<IconButton label="New bot" shape="square" onClick={newBot.start}>
						<Plus size={16} strokeWidth={1.75} />
					</IconButton>
				)
			}
		>
			<DirectoryBody>
				{error ? <Alert variant="destructive">{failureMessage(error)}</Alert> : null}
				{pin.error ? <Alert variant="destructive">{failureMessage(pin.error)}</Alert> : null}
				{newAssistant.error ? (
					<Alert variant="destructive">{failureMessage(newAssistant.error)}</Alert>
				) : null}
				{!isPending && !error && (
					<SettingsGroup
						label="Yours"
						headingLevel={2}
						action={
							<IconButton
								label="New Personal Assistant"
								size="icon-xs"
								className="max-md:size-11"
								disabled={newAssistant.isPending}
								onClick={newAssistant.start}
							>
								<Plus strokeWidth={2.2} />
							</IconButton>
						}
					>
						{assistants.length === 0 ? (
							<SettingsRow label="You have no Personal Assistant" />
						) : (
							assistants.map((bot) => <BotRow key={bot.id} bot={bot} />)
						)}
					</SettingsGroup>
				)}
				{!isPending && !error && rest.length === 0 ? (
					<EmptyState title={assistants.length > 0 ? "No other bots yet" : "No bots yet"}>
						{newBot.start && "Use New bot to make one."}
					</EmptyState>
				) : (
					rest.length > 0 && (
						<SettingsGroup label="In this workspace" headingLevel={2}>
							{rest.map((bot) => (
								<BotRow
									key={bot.id}
									bot={bot}
									onPin={(pinned) => pin.mutate({ botId: bot.id, pinned })}
									pinning={pin.isPending && pin.variables?.botId === bot.id}
								/>
							))}
						</SettingsGroup>
					)
				)}
			</DirectoryBody>
			{newBot.dialog}
		</Page>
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
	const usable = bot.permissions.talk;
	const nameClassName = "focus-ring rounded-sm hover:underline";
	return (
		<SettingsRow
			icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />}
			label={
				bot.permissions.resources.readHistory ? (
					<Link {...botLink(bot)} className={nameClassName}>
						{botLabel(bot)}
					</Link>
				) : bot.permissions.resources.openSettings ? (
					<Link {...botSettingsLink(bot)} className={nameClassName}>
						{bot.name}
					</Link>
				) : (
					bot.name
				)
			}
			sub={
				bot.deleted
					? "Your private chats, files and settings"
					: bot.assistant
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
											: bot.visibility === "private" && "Restricted",
										bot.description,
									]}
								/>
							)
			}
			trailing={
				!usable ? null : onPin ? (
					<IconButton
						label={bot.pinned ? `Unpin ${bot.name}` : `Pin ${bot.name}`}
						size="icon-xs"
						disabled={pinning}
						onClick={() => onPin(!bot.pinned)}
					>
						{bot.pinned ? <PinOff strokeWidth={2} /> : <Pin strokeWidth={2} />}
					</IconButton>
				) : (
					<RowValue>Always pinned</RowValue>
				)
			}
		/>
	);
}

/** Making the member a Personal Assistant, whatever their role, then opening it. */
function useNewAssistant() {
	const create = useCreateAssistant();
	const navigate = useNavigate();
	return {
		start: () => create.mutate(undefined, { onSuccess: (made) => void navigate(botLink(made)) }),
		isPending: create.isPending,
		error: create.error,
	};
}
