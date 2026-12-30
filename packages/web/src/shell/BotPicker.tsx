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
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * Search by name, handle or description. Supply a button for a directory action,
 * or place a ComboboxTrigger inside the page when the button moves between layouts.
 */
export function BotPicker({
	bots,
	chosen,
	onChoose,
	disabled = false,
	empty = "No bots match",
	trigger,
	children,
}: {
	bots: readonly Bot[];
	chosen?: Bot;
	onChoose: (bot: Bot) => void;
	disabled?: boolean;
	/** What the list says when there are no bots to pick. */
	empty?: string;
} & (
	| { trigger: ReactElement<{ children?: ReactNode }>; children?: never }
	| { trigger?: never; children: ReactNode }
)) {
	const menu = usePageMenu();
	const [query, setQuery] = useState("");
	const matches = fuzzySearch(
		bots,
		[(bot) => bot.name, (bot) => `@${bot.handle}`, (bot) => bot.description],
		query,
	);
	return (
		<Combobox
			// A directory has separate buttons that CSS hides at the layout breakpoint.
			{...(trigger && menu)}
			items={bots}
			filteredItems={matches}
			autoHighlight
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
			{trigger ? (
				<ComboboxTrigger render={trigger}>{trigger.props.children}</ComboboxTrigger>
			) : (
				children
			)}
			<ComboboxContent aria-label="Bots" className="w-sm min-w-0">
				<ComboboxInput showTrigger={false} placeholder="Search bots" aria-label="Search bots" />
				<ComboboxEmpty>{query.trim() === "" ? empty : noMatchesLabel("bots", query)}</ComboboxEmpty>
				<ComboboxList>
					{(bot: Bot) => (
						<ComboboxItem key={bot.id} value={bot} className="max-md:min-h-11">
							<BotChoice bot={bot} searching={query.trim() !== ""} />
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

/** The handle distinguishes bots that share a name. */
function BotChoice({ bot, searching }: { bot: Bot; searching: boolean }) {
	return (
		<span className="flex min-w-0 items-center gap-2.5 text-left">
			<span aria-hidden className="shrink-0">
				<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />
			</span>
			<span className="flex min-w-0 flex-col">
				<Text size="sm" weight="medium" className="truncate">
					{bot.name}
				</Text>
				<Text size="xs" tone="muted" className={searching ? "wrap-anywhere" : "truncate"}>
					<SpacedText parts={[`@${bot.handle}`, bot.description]} />
				</Text>
			</span>
		</span>
	);
}
