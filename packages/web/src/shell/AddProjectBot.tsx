import type { Bot } from "@sugabots/contracts";
import { useState } from "react";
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
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Search the Shared bots that can be added to the project. */
export function AddProjectBot({
	bots,
	onChoose,
	disabled,
}: {
	bots: readonly Bot[];
	onChoose: (bot: Bot) => void;
	disabled: boolean;
}) {
	const [query, setQuery] = useState("");
	const matches = fuzzySearch(bots, [(bot) => bot.name, (bot) => bot.description], query);
	return (
		<Combobox
			items={bots}
			filteredItems={matches}
			value={null}
			// Only a bot picked from the list: typing on the closed picker would otherwise pick the first match.
			onValueChange={(bot: Bot | null, { reason }) =>
				reason === "item-press" && bot && onChoose(bot)
			}
			inputValue={query}
			onInputValueChange={setQuery}
			itemToStringLabel={(bot: Bot) => bot.name}
			disabled={disabled}
		>
			<ComboboxTrigger render={<PageAddButton aria-label="Add bot">Add bot</PageAddButton>} />
			<ComboboxContent aria-label="Bots" className="min-w-64">
				<ComboboxInput showTrigger={false} placeholder="Search bots" aria-label="Search bots" />
				<ComboboxEmpty>
					{query.trim() === "" ? "Every Shared bot has been added." : noMatchesLabel("bots", query)}
				</ComboboxEmpty>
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

function BotChoice({ bot }: { bot: Bot }) {
	return (
		<span className="flex min-w-0 items-center gap-2.5 text-left">
			<span aria-hidden className="shrink-0">
				<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />
			</span>
			<span className="flex min-w-0 flex-col">
				<Text size="sm" weight="medium" className="truncate">
					{bot.name}
				</Text>
				{bot.description && (
					<Text size="xs" tone="muted" className="truncate">
						{bot.description}
					</Text>
				)}
			</span>
		</span>
	);
}
