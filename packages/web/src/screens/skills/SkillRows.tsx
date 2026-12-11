import type { Bot, SkillBot, SkillSummary, SkillVisibility } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { CircleAlert, Ellipsis } from "lucide-react";
import type { ReactNode } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { skillLink } from "@/lib/links.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/alert.tsx";
import { Avatar, AvatarFallback, AvatarGroup, AvatarGroupCount } from "@/ui/avatar.tsx";
import { Badge } from "@/ui/badge.tsx";
import { Button } from "@/ui/button.tsx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/ui/dropdown-menu.tsx";
import { ItemDescription } from "@/ui/item.tsx";
import { TableCell } from "@/ui/table.tsx";

export const visibilityLabels = { public: "Public", private: "Private" } as const;

export const visibilityDescriptions = {
	public: "Anyone in the workspace can see it and add it to their bots.",
	private: "Only the member who made it can see it and add it to their private and personal bots.",
} satisfies Record<SkillVisibility, string>;

export function SkillVisibilityBadge({ visibility }: { visibility: SkillVisibility }) {
	return (
		<Badge variant={visibility === "public" ? "secondary" : "outline"}>
			{visibilityLabels[visibility]}
		</Badge>
	);
}

const DESCRIPTION_PREVIEW_CHARACTERS = 44;

export function SkillNameCell({ skill }: { skill: SkillSummary }) {
	const description = Array.from(skill.description.replace(/\s+/g, " "));
	const preview =
		description.length > DESCRIPTION_PREVIEW_CHARACTERS
			? `${description
					.slice(0, DESCRIPTION_PREVIEW_CHARACTERS - 1)
					.join("")
					.trimEnd()}…`
			: description.join("");
	return (
		<TableCell>
			<strong>
				<Link {...skillLink(skill.id)}>{skill.name}</Link>
			</strong>
			<ItemDescription title={skill.description}>{preview}</ItemDescription>
		</TableCell>
	);
}

export function UsedByCell({
	usedBy,
	roster,
	other = false,
}: {
	usedBy: SkillSummary["usedBy"];
	roster: ReadonlyMap<string, Bot>;
	other?: boolean;
}) {
	const { count, bots } = usedBy;
	if (count === 0) return <TableCell>{other ? "No other bots" : "Not on any bot"}</TableCell>;
	const shownBots = bots.slice(0, 4);
	return (
		<TableCell>
			<AvatarGroup aria-hidden="true">
				{shownBots.map((identity) => {
					const bot = roster.get(identity.id);
					return (
						<Avatar key={identity.id} size="sm" title={identity.name}>
							{bot ? (
								<BotAvatar {...bot} size={24} />
							) : (
								<AvatarFallback>{identity.name[0]}</AvatarFallback>
							)}
						</Avatar>
					);
				})}
				{count > shownBots.length && (
					<AvatarGroupCount>+{count - shownBots.length}</AvatarGroupCount>
				)}
			</AvatarGroup>
			{count} {other && "other "}
			{count === 1 ? "bot" : "bots"}
		</TableCell>
	);
}

export function SkillActions({ name, children }: { name: string; children: ReactNode }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				render={<Button variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`} />}
			>
				<Ellipsis />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">{children}</DropdownMenuContent>
		</DropdownMenu>
	);
}

export function SkillFailure({
	title,
	error,
	message,
}: {
	title: string;
	error?: unknown;
	message?: string;
}) {
	return (
		<Alert variant="destructive">
			<CircleAlert />
			<AlertTitle>{title}</AlertTitle>
			<AlertDescription>{message ?? failureMessage(error)}</AlertDescription>
		</Alert>
	);
}

export function affectedBots(skills: readonly SkillSummary[]): SkillBot[] {
	return [
		...new Map(
			skills.flatMap(({ usedBy }) => usedBy.bots.map((bot) => [bot.id, bot] as const)),
		).values(),
	];
}
