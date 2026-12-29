import { Bot as BotIcon } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { botLabel, handleFromName } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { isOwnAssistant, ownAssistants, useBots } from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botLink } from "@/lib/links.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { type SidebarShortcuts, useSidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryPin, DirectoryRow } from "@/shell/Page.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** A member’s Personal bots and drafts first, then the Shared bots they can reach. */
export function BotsDirectory() {
	const { bots: reachable, isPending, error } = useBots();
	const shortcuts = useSidebarShortcuts();
	const newBot = useNewBot();
	const bots = reachable ?? [];
	const empty = !isPending && !error && bots.length === 0;
	const search = useSearchFilter(bots, (bot) => [bot.name, `@${bot.handle}`, bot.description]);
	const active = search.matches.filter((bot) => !bot.deleted);
	const yours = [
		...ownAssistants(active),
		...active.filter(
			(bot) =>
				!isOwnAssistant(bot) && (bot.visibility === "personal" || bot.visibility === "draft"),
		),
	];
	const shared = active.filter(
		(bot) => !isOwnAssistant(bot) && (bot.visibility === "public" || bot.visibility === "private"),
	);
	const past = search.matches.filter((bot) => bot.deleted);
	const names = Map.groupBy(bots, (bot) => bot.name);

	function row(bot: Bot) {
		return (
			<BotRow
				key={bot.id}
				bot={bot}
				showHandle={
					search.searching ||
					(names.get(bot.name)?.length ?? 0) > 1 ||
					bot.handle !== handleFromName(bot.name)
				}
				shortcuts={shortcuts}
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
					description: newBot.start
						? "Create a bot to start chatting."
						: "Ask a workspace member to share a bot with you.",
				}
			}
			toolbar={
				bots.length > 0 && (
					<FilterField
						label="Filter bots"
						placeholder="Filter by name, task or @bot"
						value={search.query}
						onChange={search.setQuery}
					/>
				)
			}
			add={newBot.start && { label: "New bot", onClick: newBot.start }}
		>
			{error ? <Alert variant="destructive">{failureMessage(error)}</Alert> : null}
			{shortcuts.error && <Alert variant="destructive">{shortcuts.error}</Alert>}
			{search.searching && search.matches.length === 0 && !error && (
				<Text as="p" role="status" size="sm" tone="muted" className="wrap-anywhere">
					{noMatchesLabel("bots", search.query)}
				</Text>
			)}
			{yours.length > 0 && <DirectoryGroup heading="Yours">{yours.map(row)}</DirectoryGroup>}
			{shared.length > 0 && (
				<DirectoryGroup heading="In this workspace">{shared.map(row)}</DirectoryGroup>
			)}
			{past.length > 0 && <DirectoryGroup heading="Past chats">{past.map(row)}</DirectoryGroup>}
			{newBot.dialog}
		</DirectoryPage>
	);
}

function BotRow({
	bot,
	showHandle,
	shortcuts,
}: {
	bot: Bot;
	showHandle: boolean;
	shortcuts: SidebarShortcuts;
}) {
	return (
		<DirectoryRow
			icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={28} />}
			render={bot.permissions.resources.readHistory ? <Link {...botLink(bot)} /> : undefined}
			name={
				<SpacedText
					parts={[
						botLabel(bot),
						showHandle && !bot.deleted && (
							<Text tone="muted" size="xs" weight="normal" className="inline-block max-w-full">
								@{bot.handle}
							</Text>
						),
					]}
				/>
			}
			details={botDetails(bot)}
			actions={
				!bot.deleted &&
				bot.permissions.talk && <DirectoryPin owner={{ bot }} shortcuts={shortcuts} />
			}
		/>
	);
}

function botDetails(bot: Bot) {
	if (bot.deleted) return "Open your previous chats and files.";
	if (isOwnAssistant(bot)) return "Your Personal Assistant";
	const access = {
		personal: "Personal",
		draft: "Unpublished",
		private: "Restricted",
		public: undefined,
	}[bot.visibility];
	return access || bot.description ? <SpacedText parts={[access, bot.description]} /> : undefined;
}
