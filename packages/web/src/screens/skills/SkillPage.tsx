import type { Skill, SkillVisibility } from "@sugabots/contracts";
import { Link, useNavigate } from "@tanstack/react-router";
import { FileText, Plus } from "lucide-react";
import { useState } from "react";
import { useBots } from "@/lib/bots.ts";
import { botSkillsLink, skillsLink, writeSkillLink } from "@/lib/links.ts";
import { useSession } from "@/lib/session.ts";
import {
	botKeepsSkill,
	skillInstructions,
	skillSaveMessage,
	useChangeBotSkill,
	useSkill,
	useSkillHistory,
	useUpdateSkill,
} from "@/lib/skills.ts";
import { MessageMarkdown } from "@/screens/MessageMarkdown.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { DirectoryBody, ListTime, Page } from "@/shell/Page.tsx";
import { Badge } from "@/ui/badge.tsx";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@/ui/breadcrumb.tsx";
import { Button } from "@/ui/button.tsx";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/ui/card.tsx";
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
import { Empty, EmptyHeader, EmptyTitle } from "@/ui/empty.tsx";
import {
	Item,
	ItemActions,
	ItemContent,
	ItemDescription,
	ItemMedia,
	ItemTitle,
} from "@/ui/item.tsx";
import { Skeleton } from "@/ui/skeleton.tsx";
import { SpacedText } from "@/ui/spaced-text.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs.tsx";
import { Textarea } from "@/ui/textarea.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group.tsx";
import { DeleteSkills } from "./DeleteSkills.tsx";
import { MakeSkillPrivate } from "./MakeSkillPrivate.tsx";
import {
	SkillActions,
	SkillFailure,
	SkillVisibilityBadge,
	visibilityDescriptions,
} from "./SkillRows.tsx";

export function SkillPage({ workspace, skillId }: { workspace: string; skillId: string }) {
	const skill = useSkill(skillId);
	if (skill.data) return <SkillDetail workspace={workspace} skill={skill.data} />;
	return (
		<Page title="Skill" place={{ kind: "tab" }}>
			<DirectoryBody>
				<Link {...skillsLink()}>Skills</Link>
				{skill.isPending ? (
					<Skeleton role="status" aria-label="Loading skill">
						&nbsp;
					</Skeleton>
				) : (
					<SkillFailure
						title="Couldn't load this skill"
						error={skill.error}
						message={
							skill.error ? undefined : "This skill isn't in this workspace's skill library."
						}
					/>
				)}
			</DirectoryBody>
		</Page>
	);
}

function SkillDetail({ workspace, skill }: { workspace: string; skill: Skill }) {
	const navigate = useNavigate();
	const { bots, error: rosterError, isPending: rosterPending } = useBots();
	const memberId = useSession().member?.id;
	const update = useUpdateSkill(skill.id);
	const attachment = useChangeBotSkill();
	const [adding, setAdding] = useState(false);
	const [deleting, setDeleting] = useState(false);
	const [makingPrivate, setMakingPrivate] = useState<Skill>();
	const [openFilePath, setOpenFilePath] = useState<string>();
	const openFile = skill.folder.files.find(({ path }) => path === openFilePath);
	const roster = new Map(bots?.map((bot) => [bot.id, bot]));
	const available = (bots ?? []).filter(
		(bot) =>
			bot.permissions.update &&
			botKeepsSkill(bot, skill, skill.visibility) &&
			!skill.usedBy.bots.some(({ id }) => id === bot.id),
	);
	const madeBy =
		skill.createdBy?.id === memberId ? "you" : (skill.createdBy?.name ?? "a former member");
	const editedBy =
		skill.lastEditedBy?.id === memberId ? "You" : (skill.lastEditedBy?.name ?? "Former member");
	const instructions = skillInstructions(skill.folder.skillMd);

	function changeVisibility(visibility: SkillVisibility, baseVersion: number) {
		void update.mutateAsync({ baseVersion, changes: { visibility } }).then(
			({ skill: updated }) => {
				setMakingPrivate(undefined);
				if (!updated) void navigate(skillsLink());
			},
			() => {},
		);
	}

	return (
		<Page
			title={skill.name}
			place={{ kind: "tab" }}
			actions={
				<ItemActions>
					{skill.permissions.edit && (
						<Badge variant="outline" render={<Link {...writeSkillLink(skill.id)} />}>
							Edit
						</Badge>
					)}
					{skill.permissions.delete && (
						<SkillActions name={skill.name}>
							<DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
								Delete
							</DropdownMenuItem>
						</SkillActions>
					)}
				</ItemActions>
			}
		>
			<DirectoryBody>
				<Breadcrumb>
					<BreadcrumbList>
						<BreadcrumbItem>
							<BreadcrumbLink render={<Link {...skillsLink()} />}>Skills</BreadcrumbLink>
						</BreadcrumbItem>
						<BreadcrumbSeparator />
						<BreadcrumbItem>
							<BreadcrumbPage>{skill.name}</BreadcrumbPage>
						</BreadcrumbItem>
					</BreadcrumbList>
				</Breadcrumb>
				<CardDescription>{skill.description}</CardDescription>
				<Item size="xs">
					<SkillVisibilityBadge visibility={skill.visibility} />
					<ItemDescription>
						<SpacedText
							parts={[
								`Made by ${madeBy}`,
								<>
									Updated <ListTime at={skill.updatedAt} />
								</>,
							]}
						/>
					</ItemDescription>
				</Item>
				<Tabs defaultValue="instructions">
					<TabsList aria-label="Skill content">
						<TabsTrigger value="instructions">Instructions</TabsTrigger>
						<TabsTrigger value="files">Files {skill.folder.files.length}</TabsTrigger>
						<TabsTrigger value="history">History {skill.version}</TabsTrigger>
					</TabsList>
					<TabsContent value="instructions">
						<Card>
							<CardHeader>
								<CardTitle>SKILL.md</CardTitle>
							</CardHeader>
							<CardContent>
								{instructions.trim() ? (
									<MessageMarkdown text={instructions} mentionable={[]} writer="bot" />
								) : (
									<Empty>
										<EmptyHeader>
											<EmptyTitle>No instructions yet</EmptyTitle>
										</EmptyHeader>
									</Empty>
								)}
							</CardContent>
						</Card>
					</TabsContent>
					<TabsContent value="files">
						<Card>
							<CardContent>
								{skill.folder.files.length === 0 ? (
									<Empty>
										<EmptyHeader>
											<EmptyTitle>No other files</EmptyTitle>
										</EmptyHeader>
									</Empty>
								) : (
									skill.folder.files.map((file) => (
										<Item key={file.path} size="xs">
											<ItemMedia variant="icon">
												<FileText />
											</ItemMedia>
											<ItemContent>
												<ItemTitle title={file.path}>{file.path}</ItemTitle>
											</ItemContent>
											<ItemActions>
												<Button
													variant="outline"
													size="sm"
													aria-label={`View ${file.path}`}
													aria-expanded={openFilePath === file.path}
													onClick={() =>
														setOpenFilePath(openFilePath === file.path ? undefined : file.path)
													}
												>
													View
												</Button>
											</ItemActions>
										</Item>
									))
								)}
							</CardContent>
						</Card>
						{openFile && (
							<Card>
								<CardHeader>
									<CardTitle>{openFile.path}</CardTitle>
								</CardHeader>
								<CardContent>
									<Textarea aria-label="File contents" readOnly value={openFile.content} />
								</CardContent>
							</Card>
						)}
					</TabsContent>
					<TabsContent value="history">
						<SkillHistory skillId={skill.id} />
					</TabsContent>
				</Tabs>
				<Card>
					<CardHeader>
						<CardTitle>
							Used by{" "}
							{skill.usedBy.count > 0 && <Badge variant="secondary">{skill.usedBy.count}</Badge>}
						</CardTitle>
						<CardDescription>Edits reach every bot here.</CardDescription>
						<CardAction>
							<Button
								size="sm"
								variant="outline"
								onClick={() => {
									attachment.reset();
									setAdding(true);
								}}
							>
								<Plus />
								Add to a bot
							</Button>
						</CardAction>
					</CardHeader>
					<CardContent>
						{skill.usedBy.count === 0 ? (
							<CardDescription>Not on any bot</CardDescription>
						) : (
							skill.usedBy.bots.map((identity) => {
								const bot = roster.get(identity.id);
								return (
									<Item
										key={identity.id}
										size="xs"
										render={bot?.permissions.talk ? <Link {...botSkillsLink(bot)} /> : undefined}
									>
										{bot && (
											<ItemMedia>
												<BotAvatar {...bot} size={24} />
											</ItemMedia>
										)}
										<ItemContent>
											<ItemTitle>{identity.name}</ItemTitle>
										</ItemContent>
									</Item>
								);
							})
						)}
					</CardContent>
				</Card>
				<Card>
					<CardHeader>
						<CardTitle>Visibility</CardTitle>
						<CardDescription>{visibilityDescriptions[skill.visibility]}</CardDescription>
					</CardHeader>
					{skill.permissions.edit && (
						<CardContent>
							<ToggleGroup
								variant="outline"
								spacing={0}
								aria-label="Visibility"
								disabled={update.isPending}
								value={[skill.visibility]}
								onValueChange={([value]) => {
									if (value === "private") {
										update.reset();
										setMakingPrivate(skill);
									} else if (value === "public") {
										changeVisibility("public", skill.version);
									}
								}}
							>
								<ToggleGroupItem value="public">Public</ToggleGroupItem>
								<ToggleGroupItem value="private">Private</ToggleGroupItem>
							</ToggleGroup>
							{!makingPrivate && update.isError && (
								<SkillFailure
									title="Couldn't change visibility"
									message={skillSaveMessage(update.error)}
								/>
							)}
						</CardContent>
					)}
				</Card>
				<Card>
					<CardHeader>
						<CardTitle>Details</CardTitle>
					</CardHeader>
					<CardContent>
						<Item size="xs">
							<ItemContent>
								<ItemTitle>Made by</ItemTitle>
							</ItemContent>
							<ItemDescription>{skill.createdBy?.id === memberId ? "You" : madeBy}</ItemDescription>
						</Item>
						<Item size="xs">
							<ItemContent>
								<ItemTitle>Last edited</ItemTitle>
							</ItemContent>
							<ItemDescription>
								<SpacedText parts={[editedBy, <ListTime key="updated" at={skill.updatedAt} />]} />
							</ItemDescription>
						</Item>
						<Item size="xs">
							<ItemContent>
								<ItemTitle>Version</ItemTitle>
							</ItemContent>
							<ItemDescription>{skill.version}</ItemDescription>
						</Item>
					</CardContent>
				</Card>
			</DirectoryBody>
			<Dialog
				open={adding}
				onOpenChange={(open) => {
					if (!attachment.isPending) setAdding(open);
				}}
			>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>Add to a bot</DialogTitle>
						<DialogDescription>Choose a bot to add {skill.name} at once.</DialogDescription>
					</DialogHeader>
					{rosterPending ? (
						<Skeleton role="status" aria-label="Loading bots">
							&nbsp;
						</Skeleton>
					) : rosterError ? (
						<SkillFailure title="Couldn't load bots" error={rosterError} />
					) : available.length === 0 ? (
						<Empty>
							<EmptyHeader>
								<EmptyTitle>No bots to add</EmptyTitle>
							</EmptyHeader>
						</Empty>
					) : (
						<Command label="Search bots">
							<CommandInput placeholder="Search bots" />
							<CommandList>
								<CommandEmpty>No matching bots</CommandEmpty>
								<CommandGroup>
									{available.map((bot) => (
										<CommandItem
											key={bot.id}
											value={bot.id}
											keywords={[bot.name, bot.handle]}
											disabled={attachment.isPending}
											onSelect={() =>
												attachment.mutate(
													{ botId: bot.id, skillId: skill.id, attached: true },
													{ onSuccess: () => setAdding(false) },
												)
											}
										>
											<BotAvatar {...bot} size={24} />
											{bot.name}
										</CommandItem>
									))}
								</CommandGroup>
							</CommandList>
						</Command>
					)}
					{attachment.isError && (
						<SkillFailure title="Couldn't add the skill" error={attachment.error} />
					)}
					<DialogFooter>
						<DialogClose render={<Button variant="outline" />} disabled={attachment.isPending}>
							Cancel
						</DialogClose>
					</DialogFooter>
				</DialogContent>
			</Dialog>

			{deleting && (
				<DeleteSkills
					workspace={workspace}
					skills={[skill]}
					onClose={() => setDeleting(false)}
					onDeleted={() => void navigate(skillsLink())}
				/>
			)}
			{makingPrivate && (
				<MakeSkillPrivate
					skill={makingPrivate}
					roster={roster}
					pending={update.isPending}
					error={update.error}
					onClose={() => {
						setMakingPrivate(undefined);
						update.reset();
					}}
					onConfirm={() => changeVisibility("private", makingPrivate.version)}
				/>
			)}
		</Page>
	);
}

function SkillHistory({ skillId }: { skillId: string }) {
	const history = useSkillHistory(skillId);
	if (history.isPending)
		return (
			<Skeleton role="status" aria-label="Loading history">
				&nbsp;
			</Skeleton>
		);
	if (history.isError)
		return <SkillFailure title="Couldn't load skill history" error={history.error} />;
	return (
		<Card>
			<CardContent>
				{history.data.length === 0 && (
					<Empty>
						<EmptyHeader>
							<EmptyTitle>No versions yet</EmptyTitle>
						</EmptyHeader>
					</Empty>
				)}
				{history.data.map((version) => (
					<Item key={version.number} size="xs">
						<ItemContent>
							<ItemTitle>Version {version.number}</ItemTitle>
							<ItemDescription>{version.author?.name ?? "Former member"}</ItemDescription>
						</ItemContent>
						<ListTime at={version.createdAt} />
					</Item>
				))}
			</CardContent>
		</Card>
	);
}
