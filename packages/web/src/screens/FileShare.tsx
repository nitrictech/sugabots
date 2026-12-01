import { Popover } from "@base-ui/react/popover";
import { cn } from "cn";
import { Check, Download, Link2, Lock, type LucideIcon, Users, X } from "lucide-react";
import { useState } from "react";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { Button } from "@/ui/button.tsx";
import { iconButtonClassName } from "@/ui/icon-button.tsx";
import { PopoverContent } from "@/ui/popover.tsx";
import { RadioGroup, RadioGroupItem } from "@/ui/radio-group.tsx";
import { useCopy } from "@/ui/use-copy.ts";

export const fileActionClass =
	"focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-sm border border-border-strong bg-chip px-2.5 font-medium text-foreground text-xs transition-colors max-md:glass max-md:h-11 max-md:rounded-full max-md:border-0 max-md:px-3.5 max-md:active:bg-hover-strong";

/** A file a written file can be saved as, as one of Share's export rows. */
export interface ExportOption {
	/** What the file is, such as "Markdown". */
	label: string;
	/** What the member gets, such as "Plain-text .md file". */
	description: string;
	Icon: LucideIcon;
	onSave: () => void;
}

/**
 * Who can open a file and how to hand it on: its link, for the members who
 * can already open it, and the files it can be saved as, for everyone else.
 * The lock says it is not open to the world, which no file is.
 */
export function FileShare({
	title,
	owner,
	link,
	exports,
}: {
	title: string;
	/** The project or bot whose file it is, which decides who can open it. */
	owner: ResourceOwner;
	/** The file's address in the app. */
	link: () => string;
	exports: readonly ExportOption[];
}) {
	const [showing, setShowing] = useState<"share" | "export">("share");
	const copying = useCopy("Copy link");
	const { who, which } = whoCanOpen(owner);
	return (
		<Popover.Root>
			<Popover.Trigger
				className={cn(
					fileActionClass,
					"hover:bg-hover data-popup-open:bg-hover max-md:data-popup-open:bg-hover-strong",
				)}
			>
				<Lock aria-hidden size={13} />
				Share
			</Popover.Trigger>
			<PopoverContent align="end" className="flex w-header-popover flex-col gap-3 rounded-xl p-3">
				<div className="flex items-center gap-2">
					<Popover.Title className="m-0 min-w-0 flex-1 truncate font-medium text-sm">
						{title}
					</Popover.Title>
					<Popover.Close aria-label="Close" className={iconButtonClassName()}>
						<X aria-hidden className="size-3.5" />
					</Popover.Close>
				</div>
				<RadioGroup
					aria-label="Share or export"
					value={showing}
					onValueChange={setShowing}
					className="w-full"
				>
					{SHOWING.map(({ value, label }) => (
						<RadioGroupItem key={value} value={value} className="flex-1 text-center">
							{label}
						</RadioGroupItem>
					))}
				</RadioGroup>
				{showing === "share" ? (
					<div className="flex gap-3 rounded-xl bg-chip p-3">
						<Users aria-hidden size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
						<div className="flex min-w-0 flex-col items-start gap-2">
							<p className="m-0 font-medium text-sm">{who}</p>
							<p className="m-0 text-muted-foreground text-xs">{which}</p>
							<Button size="sm" onClick={() => void copying.copy(link())}>
								{copying.copied ? <Check aria-hidden /> : <Link2 aria-hidden />}
								{copying.label}
							</Button>
						</div>
					</div>
				) : (
					<ul className="m-0 flex list-none flex-col p-0">
						{exports.map(({ label, description, Icon, onSave }) => (
							<li key={label}>
								<button
									type="button"
									onClick={onSave}
									className="focus-ring flex w-full items-center gap-3 rounded-lg p-1.5 text-left transition-colors hover:bg-hover"
								>
									<span className="grid size-9 shrink-0 place-items-center rounded-lg border border-border text-muted-foreground">
										<Icon aria-hidden size={16} />
									</span>
									<span className="flex min-w-0 flex-1 flex-col">
										<span className="font-medium text-sm">{label}</span>
										<span className="truncate text-muted-foreground text-xs">{description}</span>
									</span>
									<Download aria-hidden size={15} className="shrink-0 text-muted-foreground" />
								</button>
							</li>
						))}
					</ul>
				)}
			</PopoverContent>
		</Popover.Root>
	);
}

const SHOWING = [
	{ value: "share", label: "Share" },
	{ value: "export", label: "Export" },
] as const;

/**
 * Who can open the owner's files, as the member is told it: a project's
 * members, the workspace's owner and admins among them; or whoever can talk
 * to the bot whose files they are, as its visibility says.
 */
function whoCanOpen(owner: ResourceOwner): { who: string; which: string } {
	const theyAlone = "The link works for them and nobody else.";
	if ("project" in owner) {
		return {
			who: `Only members of ${owner.project.name} can open this`,
			which: `That is its members, the workspace's owner and admins among them. ${theyAlone}`,
		};
	}
	const { bot } = owner;
	switch (bot.visibility) {
		case "public":
			return {
				who: "Everyone in the workspace can open this",
				which: `Everyone in the workspace can talk to ${bot.name}, a public bot, and read its chats and files.`,
			};
		case "private":
			return {
				who: `Only members of ${bot.name} can open this`,
				which: `The workspace's owner and admins are members of this bot. ${theyAlone}`,
			};
		case "personal":
			return {
				who: "Only you can open this",
				which: `${bot.name} is your personal bot. The link works for you and nobody else.`,
			};
	}
}
