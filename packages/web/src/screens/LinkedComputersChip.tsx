import type { Bot } from "@sugabots/contracts";
import { cn } from "cn";
import { useLinkedComputers, useOpenLinkedComputer } from "@/lib/linked-computers.ts";
import { formatCount } from "@/lib/name-list.ts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip.tsx";

/** A pill as high as a line of the composer's small text, which it sits in without making it taller. */
const CHIP =
	"focus-ring -my-0.5 inline-flex h-5 max-w-60 shrink-0 cursor-pointer items-center gap-1.5 rounded-full bg-chip px-2 text-muted-foreground text-xs transition-colors hover:bg-hover hover:text-foreground data-popup-open:bg-hover data-popup-open:text-foreground";

/**
 * Under the composer, the member's linked computers `bot` may use here, and
 * whether each is online: one by name, several counted, named in a menu.
 * Choosing one opens its settings: the desktop app's This computer page
 * when the page is in the app that links it, else the account settings.
 * Nothing while they have none.
 */
export function LinkedComputersChip({ bot }: { bot: Bot }) {
	const linkedComputers = useLinkedComputers().data;
	const open = useOpenLinkedComputer();
	if (!linkedComputers || linkedComputers.length === 0) return null;
	const [only] = linkedComputers;
	if (only && linkedComputers.length === 1) {
		return (
			<Tooltip>
				<TooltipTrigger
					render={
						<button
							type="button"
							aria-label={`${only.name}, ${onlineLabel(only.online)}`}
							onClick={() => void open(only.id)}
							className={CHIP}
						/>
					}
				>
					<OnlineDot online={only.online} />
					<span className="min-w-0 truncate">{only.name}</span>
					<span className="shrink-0 text-subtle-foreground">{onlineLabel(only.online)}</span>
				</TooltipTrigger>
				<TooltipContent side="top">
					{bot.name} can use what you offer on {only.name} here
				</TooltipContent>
			</Tooltip>
		);
	}
	const computers = formatCount(linkedComputers.length, "computer", "computers");
	const online = `${linkedComputers.filter((computer) => computer.online).length} online`;
	return (
		<DropdownMenu>
			<Tooltip>
				<TooltipTrigger
					render={<DropdownMenuTrigger aria-label={`${computers}, ${online}`} className={CHIP} />}
				>
					<OnlineDot online={linkedComputers.some((computer) => computer.online)} />
					<span className="min-w-0 truncate">{computers}</span>
					<span className="shrink-0 text-subtle-foreground">{online}</span>
				</TooltipTrigger>
				<TooltipContent side="top">
					{bot.name} can use what you offer on your computers here
				</TooltipContent>
			</Tooltip>
			<DropdownMenuContent side="top" align="start" className="max-w-72">
				{linkedComputers.map((computer) => (
					<DropdownMenuItem
						key={computer.id}
						aria-label={`${computer.name}, ${onlineLabel(computer.online)}`}
						onClick={() => void open(computer.id)}
					>
						<OnlineDot online={computer.online} />
						<span className="min-w-0 flex-1 truncate">{computer.name}</span>
						<span className="shrink-0 text-muted-foreground text-xs">
							{onlineLabel(computer.online)}
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function onlineLabel(online: boolean): string {
	return online ? "Online" : "Offline";
}

/** Green while the computer's link is open, grey while it isn't, as the desktop viewer's dot is. */
function OnlineDot({ online }: { online: boolean }) {
	return (
		<span
			aria-hidden
			className={cn(
				"size-1.5 shrink-0 rounded-full",
				online ? "bg-success" : "bg-disabled-foreground",
			)}
		/>
	);
}
