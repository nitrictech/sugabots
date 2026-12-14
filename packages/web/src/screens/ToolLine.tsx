import type { Message, ToolCallPart } from "@sugabots/contracts";
import { cn } from "cn";
import { Brain } from "lucide-react";
import { useId, useState } from "react";
import type { MarkedConnector } from "@/lib/connectors.ts";
import { useNow } from "@/lib/now.ts";
import { BUILT_IN_HANDLE, splitToolKey } from "@/lib/tool-names.ts";
import {
	Activity,
	ActivityCollapsible,
	ActivityCollapsibleContent,
	ActivityCollapsibleTrigger,
	ActivityDescription,
	ActivityIcon,
	ActivityLine,
	ActivityTitle,
} from "@/screens/activity.tsx";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { ToolCallValue } from "./ToolCallValue.tsx";
import { awaitsApproval, formatElapsed } from "./tool-activity.ts";
import {
	describeNote,
	describeStep,
	describeToolSource,
	stepDetails,
	stepIcon,
	toolLineText,
	toolStepRuns,
} from "./tool-steps.ts";

/** A labelled part of a call: its input, its output or its error. */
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
			<figcaption id={labelId} className="font-medium text-2xs text-subtle-foreground">
				{label}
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
 * came back. Every level sits flush with the one above.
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
	// Open while the bot works, so its steps show as it takes them; shut once it is done, unless toggled.
	const [toggled, setToggled] = useState<boolean>();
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
	// With no time or calls to tell, there is nothing to open: its thoughts stand on their own.
	if (!label) {
		if (thoughts.length === 0) return null;
		return (
			<Activity className={cn("border-border border-b pb-2.5", className)}>
				{thoughts.map((thought) => (
					<Thought key={`thought@${thought.step}`} text={thought.text} />
				))}
			</Activity>
		);
	}
	// A step's thought comes before the calls it made; a step that made none, as the last
	// usually doesn't, thought after them all.
	const laterThoughts = thoughts
		.filter((thought) => thought.step >= runs.length)
		.map((thought) => <Thought key={`thought@${thought.step}`} text={thought.text} />);
	const line = (
		<ActivityLine status={working ? "running" : undefined}>
			<ActivityTitle className="tabular-nums">{label}</ActivityTitle>
		</ActivityLine>
	);
	return (
		<Activity className={cn("border-border border-b pb-2.5", className)}>
			{calls.length === 0 && thoughts.length === 0 ? (
				line
			) : (
				<ActivityCollapsible open={toggled ?? working} onOpenChange={setToggled}>
					<ActivityCollapsibleTrigger>{line}</ActivityCollapsibleTrigger>
					<ActivityCollapsibleContent className={FLUSH}>
						<Activity>
							{runs.flatMap((run, index) => {
								const sections = byToolSource(run.calls);
								return [
									...thoughtFor(index),
									run.narration && (
										<p
											key={`narration@${run.calls[0]?.id}`}
											className="m-0 text-body-foreground text-sm leading-relaxed"
										>
											{run.narration}
										</p>
									),
									...sections.map((section, sectionIndex) => (
										<ToolSourceSection
											key={`steps@${section[0]?.id}`}
											calls={section}
											markedConnectors={markedConnectors}
											fileNames={fileNames}
											current={
												working && index === runs.length - 1 && sectionIndex === sections.length - 1
											}
										/>
									)),
								];
							})}
							{laterThoughts}
						</Activity>
					</ActivityCollapsibleContent>
				</ActivityCollapsible>
			)}
		</Activity>
	);
}

/**
 * One step's thought, in a reply's work: shut, a brain and its first line,
 * cut short; opened, "Thought" over the whole of it.
 */
function Thought({ text }: { text: string }) {
	const [open, setOpen] = useState(false);
	const firstLine = text.trim().split("\n", 1)[0];
	return (
		<ActivityCollapsible open={open} onOpenChange={setOpen}>
			<ActivityCollapsibleTrigger>
				<ActivityLine>
					<ActivityIcon>
						<Brain />
					</ActivityIcon>
					<ActivityTitle>
						{open ? (
							"Thought"
						) : (
							<>
								{/* Read as what it is, not only as its first words. */}
								<span className="sr-only">Thought: </span>
								{firstLine}
							</>
						)}
					</ActivityTitle>
				</ActivityLine>
			</ActivityCollapsibleTrigger>
			<ActivityCollapsibleContent className={cn(FLUSH, "text-body-foreground text-sm")}>
				<p className="m-0 whitespace-pre-wrap">{text}</p>
			</ActivityCollapsibleContent>
		</ActivityCollapsible>
	);
}

/** What a collapsible's contents lose of `Activity`'s indent and rule, so each level sits flush with the one above. */
const FLUSH = "ml-0 border-l-0 pl-0 pr-0";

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
	const [toggled, setToggled] = useState<boolean>();
	const first = calls[0];
	if (!first) return null;
	if (calls.length === 1)
		return <CallLine call={first} markedConnectors={markedConnectors} fileNames={fileNames} />;
	const failed = calls.some((call) => call.status === "failed");
	return (
		<ActivityCollapsible open={toggled ?? current} onOpenChange={setToggled}>
			<ActivityCollapsibleTrigger>
				<ActivityLine status={lineStatus(calls)}>
					<CallMark
						call={first}
						connector={markedConnectors.get(splitToolKey(first.tool).handle)}
					/>
					<ActivityTitle>{toolLineText(calls, markedConnectors)}</ActivityTitle>
					<ActivityDescription className={failed ? "text-destructive-text" : undefined}>
						{calls.length} steps
					</ActivityDescription>
				</ActivityLine>
			</ActivityCollapsibleTrigger>
			<ActivityCollapsibleContent className={FLUSH}>
				<Activity className="scrollbar-on-hover max-h-80 overflow-y-auto overscroll-contain">
					{calls.map((call) => (
						<CallLine
							key={call.id}
							call={call}
							markedConnectors={markedConnectors}
							fileNames={fileNames}
						/>
					))}
				</Activity>
			</ActivityCollapsibleContent>
		</ActivityCollapsible>
	);
}

/** How a line for `calls` reads: shimmering while one runs, red once one has failed. */
function lineStatus(calls: readonly ToolCallPart[]): "running" | "error" | undefined {
	if (calls.some((call) => call.status === "running")) return "running";
	if (calls.some((call) => call.status === "failed")) return "error";
	return undefined;
}

/** A call's tool source's mark, or a tool's for one built into every bot. */
function CallMark({ call, connector }: { call: ToolCallPart; connector?: MarkedConnector }) {
	return (
		<ActivityIcon>
			{splitToolKey(call.tool).handle === BUILT_IN_HANDLE ? (
				<BuiltInToolIcon call={call} />
			) : (
				<ConnectorMark
					markId={connector?.markId}
					name={describeToolSource(call, connector)}
					size="xs"
				/>
			)}
		</ActivityIcon>
	);
}

/** One of the product's own tools, by what it does. */
function BuiltInToolIcon({ call }: { call: ToolCallPart }) {
	const Icon = stepIcon(call);
	return <Icon strokeWidth={1.75} />;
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
	const { action, subject } = describeStep(call, fileNames);
	const note = describeNote(call);
	const details = stepDetails(call);
	return (
		<ActivityCollapsible>
			<ActivityCollapsibleTrigger>
				<ActivityLine status={lineStatus([call])}>
					<CallMark call={call} connector={connector} />
					<ActivityTitle>
						{action}
						{subject && (
							<span
								title={subject.text}
								className={cn("text-subtle-foreground", subject.asCode && "font-mono")}
							>
								{" "}
								{subject.text}
							</span>
						)}
					</ActivityTitle>
					{note && (
						<ActivityDescription
							title={note.text}
							className={cn("max-w-2/5 truncate", note.failed && "text-destructive-text")}
						>
							{note.text}
						</ActivityDescription>
					)}
				</ActivityLine>
			</ActivityCollapsibleTrigger>
			<ActivityCollapsibleContent className={FLUSH}>
				<div className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-border bg-list px-3.5 py-3 text-xs">
					{call.error ? (
						<DetailBlock label="Error" value={call.error} failed />
					) : details.output !== undefined ? (
						<>
							<ToolCallValue value={details.output} />
							{details.outputCut && (
								<p className="m-0 text-2xs text-subtle-foreground">{details.outputCut}</p>
							)}
						</>
					) : (
						<p className="m-0 text-subtle-foreground">
							{call.status === "running" ? "Still running" : "Nothing came back"}
						</p>
					)}
					<Button
						variant="ghost"
						size="xs"
						aria-expanded={inputShown}
						onClick={() => setInputShown(!inputShown)}
						className="self-start"
					>
						{inputShown ? "Hide input" : "Show input"}
					</Button>
					{inputShown && (
						<>
							<p className="m-0 flex items-baseline gap-1.5 text-2xs text-subtle-foreground">
								<span className="font-medium">Tool</span>
								<code className="font-mono text-soft-foreground">{call.tool}</code>
							</p>
							{details.input !== undefined && (
								<DetailBlock
									label="Input"
									value={details.input}
									otherArguments={details.otherArguments}
								/>
							)}
						</>
					)}
				</div>
			</ActivityCollapsibleContent>
		</ActivityCollapsible>
	);
}
