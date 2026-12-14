import {
	type AutomationState,
	type BotParticipant,
	type ChatDetails,
	type ChatMessageItem,
	type Participant,
	textWithoutNarration,
} from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useState } from "react";
import { nextRunWords, useAutomations } from "@/lib/automations.ts";
import { useAutomationControls } from "@/lib/chats.ts";
import { useMarkedConnectors } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { formatClockTime, formatDay } from "@/lib/list-time.ts";
import { useOwnerOfProject } from "@/lib/owner-of-project.ts";
import {
	OwnerLink,
	ownerLinkOptions,
	type ResourceOwner,
	resourcePermissions,
} from "@/lib/resource-owner.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { FieldSeparator } from "@/ui/primitives/field.tsx";
import { TitleTag } from "@/ui/primitives/title-tag.tsx";
import { TypingDots } from "@/ui/primitives/typing-dots.tsx";
import { MessageMarkdown } from "./MessageMarkdown.tsx";
import { WorkedFor } from "./ToolLine.tsx";

/*
 * An automation's feed reads as its runs, one after another: a line naming
 * each run's day, the bot's result under it with how the run went, anything
 * said about it after, and at the foot when it runs next.
 */

type RunItem = Extract<ChatMessageItem, { kind: "run" }>;

/** How a run went, or whether its automation is on or paused, as the dot beside it says it. */
export type RunOutcome =
	| "on"
	| "posted"
	| "nothingToReport"
	| "failed"
	| "running"
	| "cancelled"
	| "paused"
	| "pausedAfterFailures";

/**
 * Each outcome in words, as `RunStatus` says it beside its dot. A run's are
 * each a word for where it got to, so a run that posted and one that had
 * nothing to report both succeeded: its chat shows which.
 */
export const RUN_OUTCOME_LABELS: Record<RunOutcome, string> = {
	on: "On",
	posted: "Succeeded",
	nothingToReport: "Succeeded",
	failed: "Failed",
	running: "Running",
	cancelled: "Canceled",
	paused: "Paused",
	pausedAfterFailures: "Paused after failures",
};

const OUTCOME_DOT: Record<RunOutcome, string> = {
	on: "bg-success",
	posted: "bg-success",
	nothingToReport: "bg-success",
	failed: "bg-destructive",
	running: "bg-muted-foreground",
	cancelled: "bg-muted-foreground",
	paused: "bg-muted-foreground",
	pausedAfterFailures: "bg-destructive",
};

/**
 * How a run in `state` went, as the dot beside it says it. One that completed
 * without having `posted` a result had nothing to report.
 */
export function outcomeOf(
	state: RunItem["state"],
	posted: boolean,
): Exclude<RunOutcome, "on" | "paused" | "pausedAfterFailures"> {
	if (state === "completed") return posted ? "posted" : "nothingToReport";
	if (state === "failed") return "failed";
	if (state === "cancelled") return "cancelled";
	return "running";
}

/** Whether an automation runs: on, paused, or paused after its runs kept failing. */
export function automationOutcome(automation: {
	state: AutomationState;
	pausedAfterFailures: boolean;
}): Extract<RunOutcome, "on" | "paused" | "pausedAfterFailures"> {
	if (automation.state === "enabled") return "on";
	return automation.pausedAfterFailures ? "pausedAfterFailures" : "paused";
}

/** How a run went, or whether its automation is on or paused, as a dot and a word. */
export function RunStatus({ outcome, className }: { outcome: RunOutcome; className?: string }) {
	return (
		<span
			className={cn("inline-flex items-center gap-1.5 text-muted-foreground text-xs", className)}
		>
			<span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", OUTCOME_DOT[outcome])} />
			{RUN_OUTCOME_LABELS[outcome]}
		</span>
	);
}

/** The line across the feed where a run starts, naming its day. */
export function RunDivider({
	at,
	owner,
	chatId,
}: {
	at: string;
	owner: ResourceOwner;
	chatId: string | undefined;
}) {
	const words = runDay(at);
	// Matches the messages' own side and top padding; these classes could go if the chat column spaced its rows.
	return (
		<FieldSeparator className="mx-5 mt-6 mb-0">
			{chatId ? (
				<OwnerLink
					owner={owner}
					to={{ page: "chat", chatId }}
					className="focus-ring rounded-sm underline underline-offset-2 hover:text-foreground"
				>
					{words}
				</OwnerLink>
			) : (
				words
			)}
		</FieldSeparator>
	);
}

/** The day a run accepted `at` ran, as its feed and search say it: "Run today", "Run on Sep 14". */
export function runDay(at: string): string {
	const day = formatDay(new Date(at));
	return day === "Today" ? "Run today" : day === "Yesterday" ? "Run yesterday" : `Run on ${day}`;
}

/** The line at the foot of an automation's feed saying when it runs next. Nothing while it loads. */
export function NextRunDivider({
	automation,
}: {
	automation: NonNullable<ChatDetails["automation"]>;
}) {
	const full = useAutomations(automation.projectId).data?.find((one) => one.id === automation.id);
	const words = automation.state === "paused" ? "Paused" : full && nextRunWords(full);
	if (!words) return null;
	// Matches the messages' own side and top padding; these classes could go if the chat column spaced its rows.
	return <FieldSeparator className="mx-5 mt-6 mb-0">{words}</FieldSeparator>;
}

/**
 * A run that posted no result, drawn as its bot's message: the work its reply
 * did, as a chat's reply shows it, then what the reply said, or, when it said
 * nothing, how it went and, when it failed, why.
 * A run that completed and said something needs no word on how it went, and
 * one that completed saying nothing says it had nothing to report. The latest
 * failure, while the automation is still failing, offers to run it again or to
 * see to the connector it needs. One still running says so with dots.
 */
export function RunMessage({
	item,
	bot,
	automation,
	chatId,
	latest,
	mentionable,
}: {
	item: RunItem;
	bot: BotParticipant;
	automation: Pick<NonNullable<ChatDetails["automation"]>, "id" | "projectId">;
	chatId: string;
	/** The newest failure while the automation is still failing, which may be retried. */
	latest: boolean;
	/** Who the report may mention, drawn as chips. */
	mentionable: Participant[];
}) {
	const controls = useAutomationControls(chatId, automation);
	const owner = useOwnerOfProject(automation.projectId);
	const markedConnectorsOf = useMarkedConnectors([bot.id], automation.projectId);
	const mayRun = owner !== undefined && resourcePermissions(owner).runAutomations;
	const [retryFailure, setRetryFailure] = useState<unknown>();
	const outcome = outcomeOf(item.state, false);
	async function retry() {
		setRetryFailure(undefined);
		try {
			await controls.runAgain();
		} catch (failure) {
			setRetryFailure(failure);
		}
	}
	// Only what the bot said after its last tool call, as a posted result would be.
	const report =
		(item.state === "completed" && item.reply && textWithoutNarration(item.reply.parts)) || null;
	return (
		<article
			aria-label={`${item.automationName}: ${RUN_OUTCOME_LABELS[outcome]}`}
			className="flex gap-3.5 px-5 pt-3.5 pb-0.5"
		>
			<span aria-hidden className="mt-0.5 flex w-9 shrink-0 justify-center">
				<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={36} />
			</span>
			<div className="flex min-w-0 flex-1 flex-col items-start">
				<div className="flex items-center gap-2 pb-px">
					<span className="font-semibold text-sm text-foreground">{bot.name}</span>
					<TitleTag>Bot</TitleTag>
					<span className="text-muted-foreground text-xs">
						{formatClockTime(new Date(item.createdAt))}
					</span>
					{!report && <RunStatus outcome={outcome} />}
				</div>
				{item.reply && (
					<WorkedFor
						message={item.reply}
						markedConnectors={markedConnectorsOf(bot.id)}
						fileNames={NO_FILE_NAMES}
						className="mt-1.5 mb-1.5"
					/>
				)}
				{report ? (
					<div className="min-w-0 self-stretch break-words text-sm text-foreground leading-normal">
						<MessageMarkdown text={report} mentionable={mentionable} writer="bot" />
					</div>
				) : outcome === "nothingToReport" ? (
					<p className="m-0 text-muted-foreground text-sm leading-normal">Nothing to report.</p>
				) : outcome === "running" ? (
					<TypingDots className="mt-2 text-muted-foreground" />
				) : (
					<p className="m-0 text-sm text-foreground leading-normal">
						{item.error ??
							(outcome === "cancelled" ? "The run ended early." : "It posted nothing.")}
					</p>
				)}
				{latest && outcome === "failed" && retryFailure !== undefined && (
					<Alert variant="destructive" className="mt-2">
						{failureMessage(retryFailure)}
					</Alert>
				)}
				{latest && outcome === "failed" && (
					<div className="mt-2 flex gap-2">
						{mayRun && (
							<Button size="sm" disabled={controls.pending} onClick={() => void retry()}>
								Retry
							</Button>
						)}
						{owner && (
							<Link
								{...ownerLinkOptions(owner, { page: "connectors" })}
								className={buttonVariants({ variant: "secondary", size: "sm" })}
							>
								Fix connector
							</Link>
						)}
					</div>
				)}
			</div>
		</article>
	);
}

/** The run's files aren't loaded with its feed, so a call reading one names it by its id. */
const NO_FILE_NAMES: ReadonlyMap<string, string> = new Map();
