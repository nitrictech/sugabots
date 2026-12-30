import type { Bot, ChatDetails, Project, Run } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import type { ChatLocation } from "@/lib/chats.ts";
import { botSettingsLink } from "@/lib/links.ts";
import { formatTimeAfterVerb } from "@/lib/list-time.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { outcomeOf, RunStatus } from "./AutomationRun.tsx";

/**
 * The top of a chat, once there is nothing older to load: what it is
 * and who is in it, as each kind says it.
 */
export function ChatIntro({
	chatLocation,
	details,
	feedBot,
	showsRunError,
}: {
	chatLocation: ChatLocation;
	details: ChatDetails;
	feedBot: Bot | undefined;
	showsRunError: boolean;
}) {
	if (details.automationRun) {
		return (
			<RunChatIntro
				run={details.automationRun}
				showsRunError={showsRunError}
				canAnswer={details.projectBots.some(({ id }) => id === details.automationRun?.botId)}
			/>
		);
	}
	if (details.chat.kind === "automation_feed") {
		return <AutomationFeedIntro lead={feedBot} />;
	}
	if ("project" in chatLocation) {
		return <ProjectChatIntro project={chatLocation.project} />;
	}
	return <BotChatIntro bot={chatLocation.bot} title={details.chat.title} />;
}

/**
 * How the run went and when. What the automation asked opens the chat as its first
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
			<Text as="div" size="sm" tone="muted" className="flex max-w-xl items-center gap-3">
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

/** The bot answering in the feed can differ from the one running the automation. */
function AutomationFeedIntro({ lead }: { lead: Bot | undefined }) {
	return (
		<div className="flex flex-col gap-1.5 px-5 pt-6 pb-4">
			<Text as="p" size="xs" tone="muted" leading="auto">
				Each run posts here.{lead && lead.model !== null && ` ${lead.name} answers new questions.`}{" "}
				Reply to a report to ask the bot that wrote it.
			</Text>
		</div>
	);
}

/** Make the audience clear to someone opening a link into the project. */
function ProjectChatIntro({ project }: { project: Project }) {
	return (
		<div className="flex flex-col gap-2 px-5 pt-2 pb-3.5">
			<Text as="div" size="sm" tone="muted" className="flex max-w-xl items-center gap-2">
				<ProjectInitial project={project} />
				<Text className="min-w-0 wrap-anywhere">
					Current and future members of {project.name} can read this chat.
				</Text>
			</Text>
			{project.leadBotId === null && project.botCount !== 0 && (
				<Text as="p" tone="muted" size="sm">
					Mention a bot to get a reply. This project has no default bot.
				</Text>
			)}
		</div>
	);
}

/** Name the bot in a chat, with a fuller introduction before the first message. */
function BotChatIntro({ bot, title }: { bot: Bot; title: string | undefined }) {
	if (bot.visibility === "draft")
		return (
			<div className="px-5 pt-2 pb-3.5">
				<Text as="p" size="sm" tone="muted">
					Only you can use {bot.name} until you publish it. This chat stays private.
				</Text>
				<Link {...botSettingsLink(bot)} className={buttonVariants({ variant: "link", size: "sm" })}>
					Review bot settings
				</Link>
			</div>
		);
	if (title) {
		return (
			<div className="flex flex-col gap-2 px-5 pt-2 pb-3.5">
				<Text as="div" size="sm" tone="muted" className="flex max-w-xl items-center gap-2">
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={20} />
					<SpacedText
						className="min-w-0 wrap-anywhere"
						parts={[`With ${bot.name}`, "Only you can open this chat."]}
					/>
				</Text>
			</div>
		);
	}
	return (
		<div className="flex flex-col gap-2 px-5 pt-2 pb-3.5">
			<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={64} />
			<Text as="p" size="sm" tone="muted" className="max-w-xl">
				This is the start of your chat with {bot.name}.{bot.description && ` ${bot.description}`}
			</Text>
		</div>
	);
}
