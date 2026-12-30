import { Bot as BotIcon } from "@nitric/suga-icons";
import { type Bot, botLabel } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { isOwnAssistant, ownAssistants, useBots } from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import { botLink } from "@/lib/links.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { useSidebarShortcuts } from "@/lib/sidebar-shortcuts.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { useNewBot } from "@/shell/NewBot.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow } from "@/shell/Page.tsx";
import { DirectoryPin } from "@/shell/WorkspaceShortcut.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

const visibility = {
	personal: "Personal",
	draft: "Unpublished",
	private: "Restricted",
	public: "Shared",
};

/** Browse Personal bots and drafts first, then the other bots available in the workspace. */
export function BotsDirectory() {
	const { bots = [], isPending, error } = useBots();
	const shortcuts = useSidebarShortcuts();
	const newBot = useNewBot();
	const search = useSearchFilter(bots, (bot) => [bot.name, `@${bot.handle}`, bot.description]);
	const { personal = [], workspace = [] } = Object.groupBy(search.matches, (bot) =>
		bot.visibility === "personal" || bot.visibility === "draft" ? "personal" : "workspace",
	);
	const yours = [...ownAssistants(personal), ...personal.filter((bot) => !isOwnAssistant(bot))];

	function row(bot: Bot) {
		return (
			<DirectoryRow
				key={bot.id}
				icon={
					<BotAvatar
						color={bot.color}
						eyes={bot.eyes}
						shape={bot.shape}
						size={44}
						className="shrink-0"
					/>
				}
				render={<Link {...botLink(bot)} />}
				name={botLabel(bot)}
				details={
					<>
						{bot.description && <span className="block">{bot.description}</span>}
						<SpacedText parts={[`@${bot.handle}`, visibility[bot.visibility]]} />
					</>
				}
				actions={
					!bot.deleted &&
					bot.permissions.talk && <DirectoryPin owner={{ bot }} shortcuts={shortcuts} />
				}
			/>
		);
	}

	return (
		<DirectoryPage
			title="Bots"
			loading={isPending}
			place={{ kind: "homeChild" }}
			empty={
				!isPending &&
				!error &&
				bots.length === 0 && {
					title: "No bots yet",
					icon: <BotIcon />,
					description: newBot.start
						? "Create a bot to start chatting."
						: "Bots you can chat with will appear here.",
				}
			}
			add={newBot.start && { label: "New bot", onClick: newBot.start }}
			toolbar={
				bots.length > 0 && (
					<FilterField label="Filter bots" value={search.query} onChange={search.setQuery} />
				)
			}
		>
			{error ? <Alert variant="destructive">{failureMessage(error)}</Alert> : null}
			{shortcuts.error && <Alert variant="destructive">{shortcuts.error}</Alert>}
			{bots.length > 0 && search.matches.length === 0 && (
				<Text role="status" tone="muted" align="center" className="wrap-anywhere">
					{noMatchesLabel("bots", search.query)}
				</Text>
			)}
			{yours.length > 0 && <DirectoryGroup heading="Yours">{yours.map(row)}</DirectoryGroup>}
			{workspace.length > 0 && (
				<DirectoryGroup heading="In this workspace">{workspace.map(row)}</DirectoryGroup>
			)}
			{newBot.dialog}
		</DirectoryPage>
	);
}
