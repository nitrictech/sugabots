import { Brain } from "@nitric/suga-icons";
import type { Message, ToolCallPart } from "@sugabots/contracts";
import { cn } from "cn";
import { useId, useState } from "react";
import type { MarkedConnector } from "@/lib/connectors.ts";
import { useNow } from "@/lib/now.ts";
import { BUILT_IN_HANDLE, splitToolKey } from "@/lib/tool-names.ts";
import { ActivityCollapsible } from "@/screens/activity.tsx";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { StatusBadge } from "@/ui/primitives/status.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { ToolCallValue } from "./ToolCallValue.tsx";
import { awaitsApproval, formatElapsed } from "./tool-activity.ts";
import {
	describeCompactStep,
	describeNote,
	describeStep,
	describeToolSource,
	stepDetails,
	stepIcon,
	toolCallFailure,
	toolLineText,
	toolStepRuns,
} from "./tool-steps.ts";

/** A call's input or error, with a visible label. */
function DetailBlock({
	label,
	value,
	otherArguments,
	failed,
}: {
	label: string;
	value: unknown;
	otherArguments?: unknown;
	failed?: boolean;
}) {
	const labelId = useId();
	return (
		<figure aria-labelledby={labelId} className="m-0 flex min-w-0 flex-col gap-1">
			<figcaption id={labelId}>
				<Text weight="medium" size="xs" tone="muted">
					{label}
				</Text>
			</figcaption>
			<ToolCallValue value={value} otherArguments={otherArguments} failed={failed} />
		</figure>
	);
}

/**
 * How long a bot worked on a reply, as one line over it: "Working for 12s",
 * counting, while it does, and "Worked for 4m 1s" once it is done. Opening it
 * lists what the bot did on the way, step by step: what it thought, which
 * opens to the whole thought; what it said it was doing; then a line for each
 * tool source it used, which opens to its calls, each of which opens to what
 * came back.
 */
export function WorkedFor({
	message,
	markedConnectors,
	fileNames,
	className,
}: {
	message: Message;
	markedConnectors: ReadonlyMap<string, MarkedConnector>;
	/** The chat's files by id, for the calls that read them. */
	fileNames: ReadonlyMap<string, string>;
	className?: string;
}) {
	// A reply stopped on a call someone has to approve isn't being worked on.
	const waiting = message.parts.some((part) => part.type === "tool_call" && awaitsApproval(part));
	const working = message.status === "writing" && !waiting;
	const now = useNow(SECOND_MS, working);
	const runs = toolStepRuns(message.parts);
	const calls = runs.flatMap((run) => run.calls);
	const thoughts = (message.thinking ?? []).toSorted((a, b) => a.step - b.step);
	const label = waiting
		? "Waiting for approval"
		: workedForText(message, now, calls, markedConnectors);
	const thoughtFor = (step: number) =>
		thoughts
			.filter((thought) => thought.step === step)
			.map((thought) => <Thought key={`thought@${thought.step}`} text={thought.text} />);
	if (!label && thoughts.length === 0) return null;

	const summary = (
		<>
			{working && <Spinner aria-hidden />}
			<Text size="sm" tone="muted" weight="normal" tabularNumbers className="truncate">
				{label}
			</Text>
		</>
	);

	// Each thought comes before its calls. The last step often has no calls.
	const steps = (
		<Stack gap={1}>
			{runs.flatMap((run, index) => {
				const sections = byToolSource(run.calls);
				return [
					...thoughtFor(index),
					run.narration && (
						<Text
							as="p"
							key={`narration@${run.calls[0]?.id}`}
							size="sm"
							leading="relaxed"
							className="wrap-anywhere"
						>
							{run.narration}
						</Text>
					),
					...sections.map((section, sectionIndex) => (
						<ToolSourceSection
							key={`steps@${section[0]?.id}`}
							calls={section}
							markedConnectors={markedConnectors}
							fileNames={fileNames}
							current={working && index === runs.length - 1 && sectionIndex === sections.length - 1}
						/>
					)),
				];
			})}
			{thoughts
				.filter((thought) => thought.step >= runs.length)
				.map((thought) => (
					<Thought key={`thought@${thought.step}`} text={thought.text} />
				))}
		</Stack>
	);
	return (
		<Stack gap={2} className={cn("@container w-full min-w-0", className)}>
			{!label ? (
				steps
			) : calls.length === 0 && thoughts.length === 0 ? (
				<Row gap={2}>{summary}</Row>
			) : (
				<ActivityCollapsible current={working} summary={summary}>
					{steps}
				</ActivityCollapsible>
			)}
			<Separator />
		</Stack>
	);
}

/** A thought opens from its first line to the full text, keeping focus on the same button. */
function Thought({ text }: { text: string }) {
	const firstLine = text.trim().split("\n", 1)[0];
	return (
		<ActivityCollapsible
			summary={(open) => (
				<>
					<Brain aria-hidden />
					<Text tone="muted" weight="normal" align="start" className="flex-1 truncate">
						{open ? (
							"Thought"
						) : (
							<>
								<span className="sr-only">Thought: </span>
								{firstLine}
							</>
						)}
					</Text>
				</>
			)}
		>
			<Text as="p" size="sm" leading="relaxed" className="wrap-anywhere whitespace-pre-wrap">
				{text}
			</Text>
		</ActivityCollapsible>
	);
}

/**
 * The work line's words. A reply with no `finishedAt` has no time to give, so
 * says what it used instead, or nothing.
 */
function workedForText(
	message: Message,
	now: number,
	calls: readonly ToolCallPart[],
	markedConnectors: ReadonlyMap<string, MarkedConnector>,
): string | undefined {
	const startedAt = Date.parse(message.createdAt);
	if (message.status === "writing") return `Working for ${formatElapsed(now - startedAt)}`;
	const workedMs = message.finishedAt ? Date.parse(message.finishedAt) - startedAt : 0;
	// A reply recorded as done the moment it began has no time worth telling.
	if (workedMs >= SECOND_MS) return `Worked for ${formatElapsed(workedMs)}`;
	return calls.length > 0 ? toolLineText(calls, markedConnectors) : undefined;
}

const SECOND_MS = 1_000;

/**
 * Calls made one after another, split wherever the tool source changes, so
 * each section is one tool source's. Tools built into every bot share no
 * tool source, so each of them is its own: commands with commands, page reads with page reads.
 */
function byToolSource(calls: readonly ToolCallPart[]): ToolCallPart[][] {
	const toolSourceKey = (call: ToolCallPart) => {
		const { handle } = splitToolKey(call.tool);
		return handle === BUILT_IN_HANDLE ? call.tool : handle;
	};
	const sections: ToolCallPart[][] = [];
	for (const call of calls) {
		const last = sections.at(-1);
		const previous = last?.at(-1);
		if (last && previous && toolSourceKey(previous) === toolSourceKey(call)) last.push(call);
		else sections.push([call]);
	}
	return sections;
}

/**
 * Calls a bot made one after another in one tool source, as one line saying so:
 * "Used HubSpot for 4s, 3 steps". Opened, the calls, in a list that scrolls
 * once it is long. A single call needs no summary, so is shown as itself.
 */
function ToolSourceSection({
	calls,
	markedConnectors,
	fileNames,
	current,
}: {
	calls: readonly ToolCallPart[];
	markedConnectors: ReadonlyMap<string, MarkedConnector>;
	fileNames: ReadonlyMap<string, string>;
	/** The calls the bot is making now, open so the running one shows. */
	current: boolean;
}) {
	const first = calls[0];
	if (!first) return null;
	if (calls.length === 1)
		return <CallLine call={first} markedConnectors={markedConnectors} fileNames={fileNames} />;
	const connector = markedConnectors.get(splitToolKey(first.tool).handle);
	const failures = calls.map(toolCallFailure);
	const failed = failures.filter((reason) => reason === "failed").length;
	const denied = failures.filter((reason) => reason === "denied").length;
	const running = calls.some((call) => call.status === "running");
	const showDeniedCount =
		denied > 0 && !running && !calls.some((call) => call.status === "awaiting_approval");
	return (
		<ActivityCollapsible
			current={current}
			mark={<CallMark call={first} connector={connector} />}
			summary={
				<>
					<Text align="start" className="min-w-0 flex-1">
						<Text weight="medium" className="block truncate">
							{showDeniedCount
								? describeToolSource(first, connector)
								: toolLineText(calls, markedConnectors)}
						</Text>
						<Text size="xs" tone="muted" tabularNumbers className="mt-0.5 block">
							{calls.length} steps
							{showDeniedCount && `, ${denied} denied`}
							{failed > 0 && (
								<Text tone="destructive" weight="medium">
									, {failed} failed
								</Text>
							)}
						</Text>
					</Text>
					{running && <Spinner aria-hidden />}
				</>
			}
		>
			<div className="max-h-80 overflow-y-auto overscroll-contain py-1 ps-3 pe-1">
				<Stack gap={1}>
					{calls.map((call) => (
						<CallLine
							key={call.id}
							call={call}
							markedConnectors={markedConnectors}
							fileNames={fileNames}
						/>
					))}
				</Stack>
			</div>
		</ActivityCollapsible>
	);
}

/** The tool source's mark, or the icon of a tool built into every bot. */
function CallMark({ call, connector }: { call: ToolCallPart; connector?: MarkedConnector }) {
	if (splitToolKey(call.tool).handle === BUILT_IN_HANDLE) {
		const Icon = stepIcon(call);
		return <Icon aria-hidden className="mt-1 size-4 shrink-0" />;
	}
	return (
		<ConnectorMark
			markId={connector?.markId}
			name={describeToolSource(call, connector)}
			size="md"
		/>
	);
}

/** Words with a shorter form for a narrow row. The form out of view isn't read out either. */
function FittedWords({ full, compact }: { full: string; compact?: string }) {
	if (!compact) return full;
	return (
		<>
			<span className="@md:hidden">{compact}</span>
			<span className="@max-md:hidden">{full}</span>
		</>
	);
}

/** One call: its mark, what it did to what, and how it went; opened, what came back. */
function CallLine({
	call,
	markedConnectors,
	fileNames,
}: {
	call: ToolCallPart;
	markedConnectors: ReadonlyMap<string, MarkedConnector>;
	fileNames: ReadonlyMap<string, string>;
}) {
	const [inputShown, setInputShown] = useState(false);
	const connector = markedConnectors.get(splitToolKey(call.tool).handle);
	const { action, subject } = describeStep(call, fileNames, connector);
	const compactStep = describeCompactStep(call);
	const note = describeNote(call);
	const details = stepDetails(call);
	// An explicit decision already has a note naming the member who denied it.
	const failure = call.approval?.status === "denied" ? undefined : toolCallFailure(call);
	const error = call.error ?? (failure === "denied" ? "Access denied" : undefined);
	// Move the whole approval or refusal into the panel when it opens.
	const detailNote = !failure && (note?.failed || call.approval) ? note : undefined;
	return (
		<ActivityCollapsible
			mark={<CallMark call={call} connector={connector} />}
			summary={(open) => (
				<>
					<Text align="start" className="min-w-0 flex-1">
						<Text weight="medium" className={cn("block", !compactStep && "truncate")}>
							<FittedWords full={action} compact={open ? undefined : compactStep?.action} />
							{subject && (
								<Text tone="muted" weight="normal" size={subject.asCode ? "xs" : undefined}>
									{" "}
									<span title={subject.text}>
										{subject.asCode ? <code>{subject.text}</code> : subject.text}
									</span>
								</Text>
							)}
						</Text>
						{failure === "denied" && !open && (
							<Text
								tone="destructive"
								size="xs"
								weight="normal"
								className="mt-1 block wrap-anywhere"
							>
								{error}
							</Text>
						)}
					</Text>
					{call.status === "running" && <Spinner aria-hidden />}
					{failure === "failed" ? (
						<StatusBadge tone="failed">
							<span title={call.error ?? undefined}>Failed</span>
						</StatusBadge>
					) : (
						!failure &&
						note &&
						!(open && detailNote) && (
							<Text
								tone={note.failed ? "destructive" : "muted"}
								size="xs"
								tabularNumbers
								className="max-w-2/5 self-center truncate"
							>
								<span title={note.text}>
									<FittedWords full={note.text} compact={compactStep?.outcome} />
								</span>
							</Text>
						)
					)}
				</>
			)}
		>
			<Surface variant="card" padding={3}>
				<Stack gap={2}>
					{detailNote && (
						<Text
							as="p"
							size="sm"
							tone={detailNote.failed ? "destructive" : "muted"}
							className="wrap-anywhere"
						>
							{detailNote.text}
						</Text>
					)}
					{error ? (
						<DetailBlock label="Error" value={error} failed />
					) : details.output !== undefined ? (
						<>
							<ToolCallValue value={details.output} />
							{details.outputCut && (
								<Text as="p" size="xs" tone="muted">
									{details.outputCut}
								</Text>
							)}
						</>
					) : (
						<Text as="p" size="sm" tone="muted">
							{call.status === "running" ? "Still running" : "Nothing came back"}
						</Text>
					)}
					<Collapsible open={inputShown} onOpenChange={setInputShown}>
						<Row gap={2} wrap>
							<CollapsibleTrigger render={<Button variant="outline" size="sm" />}>
								{inputShown ? "Hide input" : "Show input"}
							</CollapsibleTrigger>
							{inputShown && (
								<Text tone="muted" size="xs" className="wrap-anywhere">
									Tool <code>{call.tool}</code>
								</Text>
							)}
						</Row>
						<CollapsibleContent className="mt-2">
							{details.input !== undefined && (
								<DetailBlock
									label="Input"
									value={details.input}
									otherArguments={details.otherArguments}
								/>
							)}
						</CollapsibleContent>
					</Collapsible>
				</Stack>
			</Surface>
		</ActivityCollapsible>
	);
}
