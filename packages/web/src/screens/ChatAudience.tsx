import { Lock, Users } from "@nitric/suga-icons";
import {
	type Bot,
	botLabel,
	botParticipantOf,
	type CurrentUser,
	type Project,
} from "@sugabots/contracts";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { useMembersReachingProject, useProjectBots } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
	DialogTrigger,
} from "@/ui/primitives/dialog.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ScrollArea } from "@/ui/primitives/scroll-area.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { ParticipantAvatar } from "./ParticipantAvatar.tsx";

const question = "Who can read this chat?";

/** Under the draft, show who can read it independently of who will reply. */
export function ChatAudience({
	owner,
	descriptionId,
}: {
	owner: ResourceOwner;
	/** The editor points to the short label, without the button's question. */
	descriptionId: string;
}) {
	const label = "project" in owner ? `Shared with ${owner.project.name}` : "Private chat";
	const Icon = "project" in owner ? Users : Lock;
	return (
		<Dialog>
			<Tooltip>
				<TooltipTrigger
					render={
						<DialogTrigger
							// Keep the tap target without pushing a second line of feedback behind the phone tabs.
							render={
								<Button
									type="button"
									variant="ghost"
									size="sm"
									className="-my-1 -ml-2.5 max-w-full"
								/>
							}
							aria-label={`${label}. ${question}`}
						/>
					}
				>
					<Icon />
					<Text id={descriptionId} size="xs" className="truncate">
						{label}
					</Text>
				</TooltipTrigger>
				<TooltipContent>{question}</TooltipContent>
			</Tooltip>
			<DialogContent className="top-visible-center mt-(--visible-top) flex max-h-dialog flex-col">
				<DialogTitle className="mr-6 wrap-anywhere">
					{"project" in owner ? question : `Private chat with ${botLabel(owner.bot)}`}
				</DialogTitle>
				<ScrollArea className="-mx-4 grid min-h-0" role="region" aria-label="Chat access">
					<Stack gap={4} className="mx-4">
						{"project" in owner ? (
							<ProjectReaders project={owner.project} />
						) : (
							<DirectChatReaders bot={owner.bot} />
						)}
					</Stack>
				</ScrollArea>
				<DialogFooter>
					<DialogClose render={<Button type="button" />}>Done</DialogClose>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function DirectChatReaders({ bot }: { bot: Bot }) {
	const { user } = useSession();
	return (
		<>
			<DialogDescription>
				Only you can open this chat. The bot receives the messages and files you send here.
			</DialogDescription>
			<Stack gap={2}>
				{user && <MemberReader member={user} label="You" />}
				<BotReader bot={bot} />
			</Stack>
		</>
	);
}

function ProjectReaders({ project }: { project: Project }) {
	return (
		<>
			<DialogDescription className="wrap-anywhere">
				{project.visibility === "public"
					? `${project.name} is a public project. Anyone in the workspace can join.`
					: `${project.name} is a private project. You must be added to join.`}{" "}
				Members who join later can read earlier messages and files.
			</DialogDescription>
			<ProjectRoster project={project} />
		</>
	);
}

function ProjectRoster({ project }: { project: Project }) {
	const { user } = useSession();
	const members = useMembersReachingProject(project.id);
	const bots = useProjectBots(project.id);
	if (members.isError || bots.isError) {
		return (
			<Stack gap={2} align="start">
				<Text role="alert">Couldn’t load everyone who can read this chat.</Text>
				<Button
					type="button"
					variant="outline"
					size="sm"
					onClick={() => {
						void members.refetch();
						void bots.refetch();
					}}
				>
					Try again
				</Button>
			</Stack>
		);
	}
	if (members.isPending || bots.isPending) {
		return (
			<Text role="status" tone="muted">
				Loading members and bots…
			</Text>
		);
	}
	return (
		<>
			<Stack gap={2}>
				<Heading level={3} variant="section">
					Current members
				</Heading>
				{members.data.map((member) => (
					<MemberReader
						key={member.id}
						member={member}
						label={member.id === user?.id ? "You" : `@${member.handle}`}
					/>
				))}
			</Stack>
			{bots.data.length > 0 && (
				<Stack gap={2}>
					<Heading level={3} variant="section">
						Project bots
					</Heading>
					{bots.data.map((bot) => (
						<BotReader key={bot.id} bot={bot} isDefault={bot.id === project.leadBotId} />
					))}
					<Text as="p" tone="muted" size="sm">
						All project bots can read this chat. Mentioning a bot changes who replies.
					</Text>
				</Stack>
			)}
		</>
	);
}

function MemberReader({ member, label }: { member: CurrentUser; label: string }) {
	return (
		<Row gap={2}>
			<Avatar size="sm" aria-hidden>
				<AvatarImage src={member.image ?? gravatarUrl(member.email)} alt="" />
				<AvatarFallback>{memberInitials(member.name)}</AvatarFallback>
			</Avatar>
			<Row gap={1.5} wrap className="min-w-0">
				<Text className="wrap-anywhere">{member.name}</Text>
				<Text tone="muted" size="xs" className="wrap-anywhere">
					{label}
				</Text>
			</Row>
		</Row>
	);
}

function BotReader({ bot, isDefault }: { bot: Bot; isDefault?: boolean }) {
	return (
		<Row gap={2}>
			<ParticipantAvatar participant={botParticipantOf(bot)} size={24} />
			<Text className="wrap-anywhere">{botLabel(bot)}</Text>
			{isDefault && (
				<Text tone="muted" size="xs">
					Default
				</Text>
			)}
		</Row>
	);
}
