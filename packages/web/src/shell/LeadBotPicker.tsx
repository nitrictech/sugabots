import type { Bot } from "@sugabots/contracts";
import { type ReactElement, type ReactNode, useState } from "react";
import { useBots } from "@/lib/bots.ts";
import { fuzzySearch } from "@/lib/fuzzy-search.ts";
import { noMatchesLabel } from "@/lib/search-filter.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxTrigger,
} from "@/ui/primitives/combobox.tsx";
import { usePageMenu } from "@/ui/primitives/page-actions.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * Whether `bot` may be in a project that is `private` or not: a public bot in
 * any, a private bot only in a private one, and a personal bot in none.
 */
export function canBeInProject(bot: Bot, project: { readonly private: boolean }): boolean {
	if (bot.assistant) return false;
	return bot.visibility === "public" || (bot.visibility === "private" && project.private);
}

/** The bots you can talk to that may lead a project that is `private` or not. */
export function useLeadableBots(privateProject: boolean) {
	const { bots, isPending, error, refetch } = useBots();
	const leadable = bots?.filter((bot) => canBeInProject(bot, { private: privateProject })) ?? [];
	// No bot can lead the project as it is, but one could were it private.
	const privateBotsOnly =
		!privateProject &&
		leadable.length === 0 &&
		(bots?.some((bot) => canBeInProject(bot, { private: true })) ?? false);
	return { leadable, privateBotsOnly, isPending, error, refetch };
}

/**
 * Choosing a project's lead bot, which answers its chats unless members
 * mention another: one of the bots you can talk to that may be in the project,
 * added to it if it isn't in it yet.
 */
export function LeadBotPicker({
	id,
	value,
	currentLead,
	onChange,
	privateProject,
	invalid = false,
	disabled = false,
}: {
	/** For a label to name it by. */
	id?: string;
	/** The lead bot's id; null while none is chosen. */
	value: string | null;
	/**
	 * The lead bot as the project lists it, so it shows even when it is a
	 * private bot the viewer doesn't reach and so can't pick.
	 */
	currentLead?: Bot;
	onChange: (botId: string) => void;
	/** Whether the project is private, so a private bot may lead it. */
	privateProject: boolean;
	invalid?: boolean;
	disabled?: boolean;
}) {
	const { leadable, isPending } = useLeadableBots(privateProject);
	const lead =
		leadable.find((bot) => bot.id === value) ??
		(currentLead?.id === value ? currentLead : undefined);
	return (
		<BotPicker
			id={id}
			bots={leadable}
			chosen={lead}
			onChoose={(bot) => onChange(bot.id)}
			disabled={disabled || isPending}
			trigger={
				<Button
					variant="outline"
					// A list opener is named, not read out, so its name carries the bot it shows.
					aria-label={lead ? `Lead bot: ${lead.name}` : "Lead bot"}
					aria-invalid={invalid || undefined}
					aria-describedby={invalid && id ? `${id}-problem` : undefined}
					className="min-w-0 flex-1 justify-between"
				/>
			}
		>
			{lead ? (
				<BotChoice bot={lead} described={false} />
			) : (
				<Text tone="muted" weight="normal">
					{isPending ? "Loading bots…" : "Choose a bot"}
				</Text>
			)}
		</BotPicker>
	);
}

/**
 * Picking one of `bots` from a list that opens from `trigger`, which shows
 * `children`. Typing searches the bots' names first, then their descriptions.
 */
export function BotPicker({
	id,
	bots,
	chosen,
	onChoose,
	disabled = false,
	empty = "No bots match",
	trigger,
	children,
}: {
	/** For a label to name it by. */
	id?: string;
	bots: readonly Bot[];
	chosen?: Bot;
	onChoose: (bot: Bot) => void;
	disabled?: boolean;
	/** What the list says when there are no bots to pick. */
	empty?: string;
	/** The button that opens it; `children`, when given, replace what it shows. */
	trigger: ReactElement<{ children?: ReactNode }>;
	children?: ReactNode;
}) {
	const menu = usePageMenu();
	const [query, setQuery] = useState("");
	const matches = fuzzySearch(bots, [(bot) => bot.name, (bot) => bot.description], query);
	return (
		<Combobox
			{...menu}
			items={bots}
			filteredItems={matches}
			value={chosen ?? null}
			// Only a bot picked from the list: typing on the closed picker would otherwise pick the first match.
			onValueChange={(bot: Bot | null, { reason }) =>
				reason === "item-press" && bot && onChoose(bot)
			}
			inputValue={query}
			onInputValueChange={setQuery}
			itemToStringLabel={(bot: Bot) => bot.name}
			disabled={disabled}
		>
			<ComboboxTrigger id={id} render={trigger}>
				{children ?? trigger.props.children}
			</ComboboxTrigger>
			<ComboboxContent aria-label="Bots" className="min-w-64">
				<ComboboxInput showTrigger={false} placeholder="Search bots" aria-label="Search bots" />
				<ComboboxEmpty>{query.trim() === "" ? empty : noMatchesLabel("bots", query)}</ComboboxEmpty>
				<ComboboxList>
					{(bot: Bot) => (
						<ComboboxItem key={bot.id} value={bot}>
							<BotChoice bot={bot} />
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

/**
 * A bot as a choice: its face, its name, and, when `described`, as much of its
 * description as fits on a line.
 */
function BotChoice({ bot, described = true }: { bot: Bot; described?: boolean }) {
	return (
		<span className="flex min-w-0 items-center gap-2.5 text-left">
			<span aria-hidden className="shrink-0">
				<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />
			</span>
			<span className="flex min-w-0 flex-col">
				<Text size="sm" weight="medium" className="truncate">
					{bot.name}
				</Text>
				{described && bot.description && (
					<Text size="xs" tone="muted" className="truncate">
						{bot.description}
					</Text>
				)}
			</span>
		</span>
	);
}
