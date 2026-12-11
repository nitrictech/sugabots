import type { Bot, SkillSummary } from "@sugabots/contracts";
import { useQuery } from "@tanstack/react-query";
import { BookOpen, Plus } from "lucide-react";
import { useState } from "react";
import { useBots } from "@/lib/bots.ts";
import { botKeepsSkill, botSkillsQuery, useChangeBotSkill, useSkills } from "@/lib/skills.ts";
import { OwnerCrumb } from "@/shell/BotCrumb.tsx";
import { DirectoryBody, Page } from "@/shell/Page.tsx";
import { Button } from "@/ui/button.tsx";
import { Card, CardContent, CardDescription } from "@/ui/card.tsx";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/ui/command.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog.tsx";
import { DropdownMenuItem } from "@/ui/dropdown-menu.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/ui/empty.tsx";
import { ItemContent, ItemDescription, ItemTitle } from "@/ui/item.tsx";
import { Skeleton } from "@/ui/skeleton.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/ui/table.tsx";
import {
	SkillActions,
	SkillFailure,
	SkillNameCell,
	SkillVisibilityBadge,
	UsedByCell,
} from "./SkillRows.tsx";

export function BotSkillsPage({ bot }: { bot: Bot }) {
	const owner = { bot };
	const skills = useQuery(botSkillsQuery(bot.id));
	const { bots } = useBots();
	const roster = new Map(bots?.map((one) => [one.id, one]));
	const [adding, setAdding] = useState(false);
	const change = useChangeBotSkill();
	const canManage = bot.permissions.update;
	const attached = skills.data ?? [];

	function toggle(skillId: string, add: boolean) {
		change.mutate({ botId: bot.id, skillId, attached: add });
	}

	return (
		<Page
			title="Skills"
			parent={<OwnerCrumb owner={owner} />}
			place={{ kind: "owner", owner }}
			actions={
				canManage && (
					<Button
						disabled={!skills.data}
						onClick={() => {
							change.reset();
							setAdding(true);
						}}
					>
						<Plus />
						Add skills
					</Button>
				)
			}
		>
			<DirectoryBody>
				<CardDescription>
					{bot.name} reads one of these when a job calls for it. In a chat with {bot.name}, type /
					to call one yourself.
				</CardDescription>
				{!adding && change.isError && (
					<SkillFailure title="Couldn't change this bot's skills" error={change.error} />
				)}
				{skills.isPending ? (
					<Skeleton role="status" aria-label="Loading skills">
						&nbsp;
					</Skeleton>
				) : skills.isError ? (
					<SkillFailure title="Couldn't load this bot's skills" error={skills.error} />
				) : attached.length === 0 ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<BookOpen />
							</EmptyMedia>
							<EmptyTitle>No skills on {bot.name}</EmptyTitle>
							<EmptyDescription>
								Skills added from the skill library will appear here.
							</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<Card>
						<CardContent>
							<Table aria-label={`Skills on ${bot.name}`}>
								<TableHeader>
									<TableRow>
										<TableHead>Skill</TableHead>
										<TableHead>Visibility</TableHead>
										<TableHead>Also used by</TableHead>
										{canManage && <TableHead aria-label="Actions" />}
									</TableRow>
								</TableHeader>
								<TableBody>
									{attached.map((skill) => (
										<TableRow key={skill.id}>
											<SkillNameCell skill={skill} />
											<TableCell>
												<SkillVisibilityBadge visibility={skill.visibility} />
											</TableCell>
											<UsedByCell usedBy={skill.usedBy} roster={roster} other />
											{canManage && (
												<TableCell>
													<SkillActions name={skill.name}>
														<DropdownMenuItem
															variant="destructive"
															disabled={change.isPending}
															onClick={() => toggle(skill.id, false)}
														>
															Remove from {bot.name}
														</DropdownMenuItem>
													</SkillActions>
												</TableCell>
											)}
										</TableRow>
									))}
								</TableBody>
							</Table>
						</CardContent>
					</Card>
				)}
			</DirectoryBody>
			<Dialog
				open={adding}
				onOpenChange={(open) => {
					if (!change.isPending) setAdding(open);
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Add skills to {bot.name}</DialogTitle>
						<DialogDescription>
							Choosing a skill adds it to {bot.name} at once, and choosing it again takes it off.
							{bot.visibility === "public" &&
								` ${bot.name} is public, so it can only use public skills.`}
						</DialogDescription>
					</DialogHeader>
					<BotSkillChoices
						bot={bot}
						attached={attached}
						pending={change.isPending}
						choose={toggle}
					/>
					{change.isError && (
						<SkillFailure title="Couldn't change this bot's skills" error={change.error} />
					)}
					<DialogFooter>
						<CardDescription aria-live="polite">
							On {bot.name}: {attached.length} {attached.length === 1 ? "skill" : "skills"}
						</CardDescription>
						<DialogClose render={<Button variant="outline" />} disabled={change.isPending}>
							Done
						</DialogClose>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</Page>
	);
}

function BotSkillChoices({
	bot,
	attached,
	pending,
	choose,
}: {
	bot: Bot;
	attached: readonly SkillSummary[];
	pending: boolean;
	choose: (skillId: string, add: boolean) => void;
}) {
	const library = useSkills();
	if (library.isPending)
		return (
			<Skeleton role="status" aria-label="Loading the skill library">
				&nbsp;
			</Skeleton>
		);
	if (library.isError)
		return <SkillFailure title="Couldn't load the skill library" error={library.error} />;
	const available = library.data.filter((skill) => botKeepsSkill(bot, skill, skill.visibility));
	const unavailable = library.data.filter((skill) => !botKeepsSkill(bot, skill, skill.visibility));
	return (
		<Command label="Search skills">
			<CommandInput placeholder="Search skills" />
			<CommandList>
				<CommandEmpty>No matching skills</CommandEmpty>
				{available.length > 0 && (
					<CommandGroup heading={bot.visibility === "public" ? "Public" : "Available skills"}>
						{available.map((skill) => {
							const checked = attached.some(({ id }) => id === skill.id);
							return (
								<CommandItem
									key={skill.id}
									value={skill.id}
									keywords={[skill.name, skill.description]}
									data-checked={checked}
									aria-label={`${skill.name}, ${checked ? "on this bot" : "available"}`}
									disabled={pending}
									onSelect={() => choose(skill.id, !checked)}
								>
									<ItemContent>
										<ItemTitle>{skill.name}</ItemTitle>
										<ItemDescription>{skill.description}</ItemDescription>
									</ItemContent>
								</CommandItem>
							);
						})}
					</CommandGroup>
				)}
				{unavailable.length > 0 && (
					<CommandGroup heading="Private: only on your private and personal bots">
						{unavailable.map((skill) => (
							<CommandItem
								key={skill.id}
								value={skill.id}
								keywords={[skill.name, skill.description]}
								disabled
							>
								<ItemContent>
									<ItemTitle>{skill.name}</ItemTitle>
									<ItemDescription>{skill.description}</ItemDescription>
								</ItemContent>
							</CommandItem>
						))}
					</CommandGroup>
				)}
			</CommandList>
		</Command>
	);
}
