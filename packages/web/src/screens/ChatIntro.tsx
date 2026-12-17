import type { Bot, BotParticipant, ChatDetails, Project, Run } from "@sugabots/contracts";
import type { ChatLocation } from "@/lib/chats.ts";
import { formatTimeAfterVerb } from "@/lib/list-time.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { outcomeOf, RunStatus } from "./AutomationRun.tsx";
import { leadOf } from "./chat-location.ts";

/**
 * The top of a chat, once there is nothing older to load: what it is
 * and who is in it, as each kind says it.
 */
export function ChatIntro({
	chatLocation,
	projectChatName,
	details,
	showsRunError,
}: {
	chatLocation: ChatLocation;
	/** What a project's chat is called, as its project lists it. */
	projectChatName: string;
	details: ChatDetails;
	showsRunError: boolean;
}) {
	if (details.automationRun) {
		return (
			<RunChatIntro
				run={details.automationRun}
				showsRunError={showsRunError}
				canAnswer={leadOf(chatLocation, details) !== undefined}
			/>
		);
	}
	if (details.chat.kind === "automation_feed") {
		return <AutomationFeedIntro title={details.chat.title} lead={leadOf(chatLocation, details)} />;
	}
	if ("project" in chatLocation) {
		return <ProjectChatIntro project={chatLocation.project} name={projectChatName} />;
	}
	return <BotChatIntro bot={chatLocation.bot} title={details.chat.title} />;
}

/**
 * The top of a run's chat, as a bot's chat's: the automation's name, then how
 * the run went and when. What the automation asked opens the chat as its first
 * message. A failure without a visible reply shows its reason here.
 */
function RunChatIntro({
	run,
	showsRunError,
	canAnswer,
}: {
	run: Run;
	showsRunError: boolean;
	canAnswer: boolean;
}) {
	return (
		<div className="flex flex-col gap-2 px-5 pt-2 pb-3.5">
			<Heading level={2} size="2xl" className="text-balance">
				{run.automationName}
			</Heading>
			<Text as="p" size="sm" tone="muted" className="flex max-w-xl items-center gap-3">
				<RunStatus outcome={outcomeOf(run.state, run.posted)} className="text-sm" />
				<span>Run {formatTimeAfterVerb(new Date(run.acceptedAt), new Date())}</span>
			</Text>
			{run.state === "failed" && run.error && !showsRunError && (
				<Text as="p" size="sm" tone="destructive" leading="auto">
					{run.error}
				</Text>
			)}
			{!canAnswer && (
				<Text as="p" size="sm" tone="muted" leading="auto">
					The bot that ran this can no longer reply here.
				</Text>
			)}
		</div>
	);
}

/** The top of an automation's feed: what the automation is called, and the bot that runs it, its project's lead. */
function AutomationFeedIntro({ title, lead }: { title: string; lead: BotParticipant | undefined }) {
	return (
		<div className="flex flex-col gap-1.5 px-5 pt-6 pb-4">
			<Heading level={2}>{title}</Heading>
			<Text as="p" size="xs" tone="muted" leading="auto">
				{lead && `Runs as ${lead.name}. `}Each run posts here.
			</Text>
		</div>
	);
}

/** The top of a project's chat: what it is about, and the project it is in. */
function ProjectChatIntro({ project, name }: { project: Project; name: string }) {
	return (
		<div className="flex flex-col gap-2 px-5 pt-2 pb-3.5">
			<Heading level={2} size="2xl" className="text-balance">
				{name}
			</Heading>
			<Text as="p" size="sm" tone="muted" className="flex max-w-xl items-center gap-2">
				<ProjectInitial project={project} />
				In {project.name}
			</Text>
			{project.leadBotId === null && project.botCount !== 0 && (
				<Text as="p" tone="muted" size="sm">
					Mention a bot to get a reply. This project has no default bot.
				</Text>
			)}
		</div>
	);
}

/** The top of a bot's chat: what it is about, with whom, or, before it has a name, whom it is with. */
function BotChatIntro({ bot, title }: { bot: Bot; title: string | undefined }) {
	// A bot's chat is about something, so its name leads and the bot is beside it, smaller.
	if (title) {
		return (
			<div className="flex flex-col gap-2 px-5 pt-2 pb-3.5">
				<Heading level={2} size="2xl" className="text-balance">
					{title}
				</Heading>
				<Text as="p" size="sm" tone="muted" className="flex max-w-xl items-center gap-2">
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={20} />
					With {bot.name}
				</Text>
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-2 px-5 pt-2 pb-3.5">
			<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={64} />
			<Heading level={2} size="2xl" className="mt-1">
				{bot.name}
			</Heading>
			<Text as="p" size="sm" tone="muted" className="max-w-xl">
				This is the start of your chat with {bot.name}.{bot.description && ` ${bot.description}`}
			</Text>
		</div>
	);
}
