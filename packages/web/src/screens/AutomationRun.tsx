import {
	type AutomationState,
	type ChatDetails,
	type ChatMessageItem,
	type Participant,
	textWithoutNarration,
} from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { useState } from "react";
import { nextRunWords, useAutomations } from "@/lib/automations.ts";
import { useAutomationControls, useStopRun } from "@/lib/chats.ts";
import { useMarkedConnectors } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { formatClockTime, formatDay } from "@/lib/list-time.ts";
import { useOwnerOfProject } from "@/lib/owner-of-project.ts";
import {
	automationBotProblem,
	ownerLinkOptions,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { useSaving } from "@/lib/saving.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { FieldSeparator } from "@/ui/primitives/field.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { StatusBadge } from "@/ui/primitives/status.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { MessageMarkdown } from "./MessageMarkdown.tsx";
import { WorkedFor } from "./ToolLine.tsx";

/*
 * An automation's feed reads as its runs, one after another: a line naming
 * each run's day, the bot's result under it with how the run went, anything
 * said about it after, and at the foot when it runs next.
 */

type RunItem = Extract<ChatMessageItem, { kind: "run" }>;

/** How a run went, or whether its automation is on or paused. */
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
 * A run that posted and one that had nothing to report both succeeded.
 * Its chat shows which.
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

const OUTCOME_TONE = {
	on: "working",
	posted: "working",
	nothingToReport: "working",
	failed: "failed",
	cancelled: "off",
	paused: "off",
	pausedAfterFailures: "failed",
} as const;

/**
 * A run that completed without having `posted` a result had nothing to report.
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

/** Keep the outcome visible in the feed, the run's chat and the sidebar. */
export function RunStatus({ outcome, className }: { outcome: RunOutcome; className?: string }) {
	return (
		<Text className={cn("inline-flex", className)}>
			{outcome === "running" ? (
				<Badge variant="secondary">
					<Spinner aria-hidden />
					{RUN_OUTCOME_LABELS[outcome]}
				</Badge>
			) : (
				<StatusBadge tone={OUTCOME_TONE[outcome]}>{RUN_OUTCOME_LABELS[outcome]}</StatusBadge>
			)}
		</Text>
	);
}

/** A queued or active run can be stopped independently of its automation's schedule. */
export function StopRun({
	owner,
	runId,
	chatId,
}: {
	owner: ResourceOwner;
	runId: string;
	chatId: string;
}) {
	const [open, setOpen] = useState(false);
	const stop = useStopRun(resourceProjectId(owner), runId, chatId);
	return (
		<>
			<Button
				size="xs"
				variant="outline"
				disabled={stop.isSuccess}
				onMouseDown={(event) => {
					// Blurring a draft brings the phone's tabs back and moves the button before the click.
					if (event.currentTarget.form?.contains(document.activeElement)) event.preventDefault();
				}}
				onClick={() => {
					stop.reset();
					setOpen(true);
				}}
			>
				Stop run
			</Button>
			<DeleteDialog
				open={open}
				onOpenChange={setOpen}
				title="Stop this run?"
				description="Pending approvals will be withdrawn. Future runs will stay scheduled. Actions already sent can’t be undone."
				pending={stop.isPending}
				error={stop.isError ? failureMessage(stop.error) : undefined}
				confirmLabel="Stop run"
				onDelete={() => stop.mutate(undefined, { onSuccess: () => setOpen(false) })}
			/>
		</>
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
	return (
		<FieldSeparator className="mx-5 mt-6 mb-0">
			{chatId ? (
				<Link
					{...ownerLinkOptions(owner, { page: "chat", chatId })}
					className={buttonVariants({ variant: "link", size: "xs" })}
				>
					{words}
				</Link>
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

type FeedAutomation = Pick<NonNullable<ChatDetails["automation"]>, "id" | "projectId">;

/** A retry and the next scheduled run both use the automation's current target. */
function useFeedAutomation({ id, projectId }: FeedAutomation) {
	const owner = useOwnerOfProject(projectId);
	const definition = useAutomations(projectId).data?.find((one) => one.id === id);
	if (!owner || !definition) return;
	return { owner, definition, problem: automationBotProblem(owner, definition) };
}

/** Show when the next run starts, or how to restore an unavailable bot. */
export function NextRunDivider({ automation }: { automation: FeedAutomation }) {
	const feed = useFeedAutomation(automation);
	if (!feed) return null;
	const { owner, definition, problem } = feed;
	if (problem) {
		return (
			<Stack gap={1} align="center" className="mx-5 mt-6">
				<Text size="sm" tone="muted" align="center">
					{problem}
				</Text>
				<Link
					{...ownerLinkOptions(owner, { page: "automation", automationId: automation.id })}
					className={buttonVariants({ variant: "link", size: "xs" })}
				>
					Automation settings
				</Link>
			</Stack>
		);
	}
	const words = definition.state === "paused" ? "Paused" : nextRunWords(definition);
	if (!words) return null;
	return <FieldSeparator className="mx-5 mt-6 mb-0">{words}</FieldSeparator>;
}

/**
 * A run that posted no result, drawn as its bot's message: the work its reply
 * did, as a chat's reply shows it, then what the reply said, or, when it said
 * nothing, how it went and, when it failed, why.
 * A run that completed and said something needs no word on how it went, and
 * one that completed saying nothing says it had nothing to report. The latest
 * failure, while the automation is still failing, offers to run it again or to
 * see to the connector it needs.
 */
export function RunMessage({
	owner,
	item,
	automation,
	chatId,
	latest,
	mentionable,
}: {
	owner: ResourceOwner;
	item: RunItem;
	automation: FeedAutomation;
	chatId: string;
	/** The newest failure while the automation is still failing, which may be retried. */
	latest: boolean;
	/** Who the report may mention, drawn as chips. */
	mentionable: Participant[];
}) {
	const bot = item.reply?.author.kind === "bot" ? item.reply.author : undefined;
	const markedConnectors = useMarkedConnectors(automation.projectId);
	const outcome = outcomeOf(item.state, false);
	// Only what the bot said after its last tool call, as a posted result would be.
	const report =
		(item.state === "completed" && item.reply && textWithoutNarration(item.reply.parts)) || null;
	return (
		<article
			aria-label={`${item.automationName}: ${RUN_OUTCOME_LABELS[outcome]}`}
			aria-busy={outcome === "running"}
			className="px-5 pt-3.5 pb-0.5"
		>
			<Stack gap={2} align="start">
				<header className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
					<Row gap={2} className="min-w-0">
						{bot && (
							<span aria-hidden className="shrink-0">
								<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={16} />
							</span>
						)}
						<Text size="sm" weight="semibold" className="wrap-anywhere">
							{bot?.name ?? item.automationName}
						</Text>
					</Row>
					<Text size="xs" tone="muted">
						<time dateTime={item.createdAt}>{formatClockTime(new Date(item.createdAt))}</time>
					</Text>
					{!report && <RunStatus outcome={outcome} />}
					{outcome === "running" && resourcePermissions(owner).runAutomations && (
						<StopRun owner={owner} runId={item.id} chatId={chatId} />
					)}
				</header>
				{item.reply && (
					<WorkedFor
						message={item.reply}
						markedConnectors={markedConnectors}
						fileNames={NO_FILE_NAMES}
					/>
				)}
				{report ? (
					<Text as="div" size="sm" leading="normal" className="self-stretch wrap-anywhere">
						<MessageMarkdown text={report} mentionable={mentionable} writer="bot" />
					</Text>
				) : outcome === "nothingToReport" ? (
					<Text as="p" size="sm" tone="muted">
						Nothing to report.
					</Text>
				) : (
					outcome !== "running" && (
						<Text as="p" size="sm" className="wrap-anywhere">
							{item.error ??
								(outcome === "cancelled" ? "The run ended early." : "It posted nothing.")}
						</Text>
					)
				)}
				{latest && outcome === "failed" && (
					<FailedRunActions automation={automation} chatId={chatId} />
				)}
			</Stack>
		</article>
	);
}

/** A missing named bot is fixed in automation settings, linked at the foot of the feed. */
function FailedRunActions({ automation, chatId }: { automation: FeedAutomation; chatId: string }) {
	const feed = useFeedAutomation(automation);
	const controls = useAutomationControls(chatId, automation);
	const { save, failure } = useSaving();
	if (!feed || feed.definition.unavailableBotName) return null;
	return (
		<>
			{failure !== undefined && (
				<Alert variant="destructive" className="wrap-anywhere">
					{failureMessage(failure)}
				</Alert>
			)}
			<Row gap={2} wrap>
				{!feed.problem && resourcePermissions(feed.owner).runAutomations && (
					<Button
						size="sm"
						disabled={controls.pending}
						onClick={() => void save(controls.runAgain)}
					>
						Retry
					</Button>
				)}
				<Link
					{...ownerLinkOptions(feed.owner, { page: "connectors" })}
					className={buttonVariants({ variant: "secondary", size: "sm" })}
				>
					Fix connector
				</Link>
			</Row>
		</>
	);
}

/** The run's files aren't loaded with its feed, so a call reading one names it by its id. */
const NO_FILE_NAMES: ReadonlyMap<string, string> = new Map();
