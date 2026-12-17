import type { Bot } from "@sugabots/contracts";
import { type ReactElement, type ReactNode, useState } from "react";
import { fuzzySearch } from "@/lib/fuzzy-search.ts";
import { noMatchesLabel } from "@/lib/search-filter.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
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
