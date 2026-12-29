import { Check, ChevronDown, ChevronUp, X } from "@nitric/suga-icons";
import {
	type BotParticipant,
	type BotVisibility,
	botParticipantOf,
	type ToolCallPart,
} from "@sugabots/contracts";
import { cn } from "cn";
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { hostRequestPresentation } from "@/lib/approval-tool-source.ts";
import { awaitedApprovers, closedApprovalMessage, routineChangeMessage } from "@/lib/approvals.ts";
import { useBots } from "@/lib/bots.ts";
import { useReviewToolCall } from "@/lib/chat-query.ts";
import { type MarkedConnector, useApprovalConnector } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useProjectBots, useProjects } from "@/lib/projects.ts";
import { timeZonePlace } from "@/lib/time-zones.ts";
import { connectorLabel, splitToolKey, stepLabel, wordsFromKey } from "@/lib/tool-names.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/ui/primitives/card.tsx";
import { Dialog, DialogClose, DialogDescription, DialogTrigger } from "@/ui/primitives/dialog.tsx";
import { DialogActions, DialogPanel, DialogTitleBar } from "@/ui/primitives/dialog-panel.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ScrollArea } from "@/ui/primitives/scroll-area.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/ui/primitives/table.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { InstructionReview } from "./InstructionReview.tsx";
import { ProjectMention } from "./ProjectMention.tsx";
import { awaitsApproval } from "./tool-activity.ts";

type Asker = Pick<BotParticipant, "name" | "color" | "eyes" | "shape"> & { id?: string };
type Decision = "allow_once" | "deny" | "publish";

/**
 * A bot's approval request and its outcome in a chat. Members can review the
 * exact input in the card on desktop or in a full-screen dialog on a phone.
 */
export function ToolApprovalCard({
	call,
	bot,
	chatId,
	projectId,
	canApprove,
	connector: legacyConnector,
}: {
	call: ToolCallPart;
	/** The bot whose reply is waiting on this. */
	bot: Asker;
	chatId: string;
	projectId?: string | null | undefined;
	/** Whether the reader may answer it. */
	canApprove: boolean;
	connector?: MarkedConnector;
}) {
	const review = useReviewToolCall(chatId, call.approval?.id);
	const [reviewing, setReviewing] = useState(false);
	const panel = useRef<HTMLDivElement>(null);
	const answerable = awaitsApproval(call) && canApprove;
	const boundConnector = useApprovalConnector(call, projectId, answerable);
	const connector = call.approval?.connector ? boundConnector : legacyConnector;
	const { handle, name } = splitToolKey(call.tool);
	const where = handle ? connectorLabel(handle, connector?.name) : "";
	const action = stepLabel(call.tool, name);
	const hostRequest = hostRequestPresentation(call.tool, bot.name);
	const instructionVisibility = call.approval?.instructionVisibility;
	const who = instructionVisibility
		? `${bot.name} suggested new instructions`
		: (hostRequest?.description ?? `${bot.name} wants to use ${where || "a tool"}`);
	const mark = (
		<ConnectorMark
			markId={connector?.markId}
			name={where || action}
			icon={hostRequest?.icon}
			size="sm"
		/>
	);
	const destination = (
		<ApprovalDestination
			botName={bot.name}
			call={call}
			connectorUrl={boundConnector?.url}
			connectorChanged={boundConnector?.changed}
		/>
	);
	// The answer stays given from when it is sent until the chat's events say
	// the call is decided, a moment after the decision is accepted.
	const sent = review.isPending || review.isSuccess;
	const decide = (decision: Decision) =>
		review.mutate({ call, decision }, { onSuccess: () => setReviewing(false) });
	const decided = call.approval;
	// Only an answer given here is announced; one already in the history is just read.
	const announced = review.isSuccess;
	const status =
		awaitsApproval(call) && !canApprove ? (
			<Text as="p" size="sm" tone="muted" className="wrap-anywhere">
				{awaitedApprovers(call)}
			</Text>
		) : decided?.status === "allowed" ? (
			<Outcome announced={announced} icon={<Check aria-hidden />}>
				{instructionVisibility ? "Approved" : "Allowed"}
				{decided.decidedByName && ` by ${decided.decidedByName}`}
			</Outcome>
		) : decided?.closedBecause ? (
			<Text
				as="p"
				size="sm"
				tone="muted"
				role={review.error ? "status" : undefined}
				className="wrap-anywhere"
			>
				{closedApprovalMessage(call, bot.name)}
			</Text>
		) : decided?.status === "denied" ? (
			<Outcome announced={announced} icon={<X aria-hidden />}>
				{instructionVisibility ? (
					"Instructions unchanged."
				) : (
					<>
						Denied{decided.decidedByName && ` by ${decided.decidedByName}`}. {bot.name} won't go
						ahead.
					</>
				)}
			</Outcome>
		) : null;

	const answer = {
		instructionVisibility,
		projectBot: call.approval?.briefDestination?.projectBot,
		pending: sent,
		error: review.error,
		onDecide: decide,
		actionLabel: action,
	};

	return (
		<Dialog open={reviewing} onOpenChange={setReviewing}>
			<section
				aria-label={`Approval request: ${where ? `${action} in ${where}` : action}`}
				className="min-w-0 max-w-md wrap-anywhere"
			>
				<Card size="sm">
					<CardHeader>
						<Row gap={2.5}>
							{mark}
							<Stack gap={0.5} className="min-w-0">
								<CardTitle>{action}</CardTitle>
								<Text size="xs" tone="muted">
									{who}
								</Text>
							</Stack>
						</Row>
					</CardHeader>
					{!instructionVisibility && (
						<CardContent>
							{destination}
							<FoldedRequest call={call} reviewInDialogOnPhone />
						</CardContent>
					)}
					<CardFooter
						className={cn(
							"flex-col items-stretch",
							!instructionVisibility && !answerable && !status && "md:hidden",
						)}
					>
						{status}
						{answerable && !instructionVisibility && (
							<div className="max-md:hidden">
								<Answer {...answer} />
							</div>
						)}
						<DialogTrigger
							render={
								<Button
									size="lg"
									variant={answerable ? "default" : "secondary"}
									className={cn("w-full", !instructionVisibility && "md:hidden")}
								/>
							}
						>
							{answerable ? "Review" : "See request"}
						</DialogTrigger>
					</CardFooter>
				</Card>
			</section>
			<DialogPanel ref={panel} initialFocus={panel}>
				<DialogTitleBar
					title={action}
					start={
						<IconButton label="Close" floatsOnPhone render={<DialogClose />}>
							<X aria-hidden />
						</IconButton>
					}
					end={mark}
				/>
				<ScrollArea className="min-h-0 max-md:flex-1">
					<section aria-label="Tool request" className="px-4 pt-1 pb-safe-or-4">
						<Stack gap={3}>
							<Row gap={2.5}>
								<BotAvatar
									color={bot.color}
									eyes={bot.eyes}
									shape={bot.shape}
									size={36}
									className="shrink-0"
								/>
								<DialogDescription className="min-w-0 wrap-anywhere">{who}</DialogDescription>
							</Row>
							{status}
							{destination}
							<ReviewRequest call={call} />
						</Stack>
					</section>
				</ScrollArea>
				{answerable && <Answer {...answer} pinned />}
			</DialogPanel>
		</Dialog>
	);
}

/**
 * What became of an answered request, with a mark for which way it went.
 * `announced` makes it a live region, for an answer the reader just gave.
 */
function Outcome({
	announced,
	icon,
	children,
}: {
	announced: boolean;
	icon: ReactNode;
	children: ReactNode;
}) {
	return (
		<Text
			as="p"
			size="sm"
			tone="muted"
			role={announced ? "status" : undefined}
			className="flex items-start gap-1.5 wrap-anywhere"
		>
			<span className="mt-1 shrink-0">{icon}</span>
			<span>{children}</span>
		</Text>
	);
}

/** Show a few lines in the chat. The full input is always available, even for short requests. */
export function FoldedRequest({
	call,
	reviewInDialogOnPhone = false,
}: {
	call: ToolCallPart;
	/** Only the chat card has a separate Review button on phones. */
	reviewInDialogOnPhone?: boolean;
}) {
	const bodyId = useId();
	const [open, setOpen] = useState(false);
	const request = useRef<HTMLElement>(null);
	// The input precedes the disclosure, so Tab would otherwise skip straight to Allow.
	useEffect(() => {
		if (open) request.current?.focus();
	}, [open]);
	if (call.approval?.briefDestination) return <ReviewRequest call={call} />;
	const { input } = call;
	return (
		<Stack gap={2} className="min-w-0">
			<section
				ref={request}
				id={bodyId}
				aria-label={open ? "Tool request" : undefined}
				tabIndex={open ? 0 : undefined}
				className={
					open
						? "max-h-tool-input overflow-y-auto overscroll-contain"
						: "max-h-16 overflow-hidden has-[table]:max-h-36"
				}
			>
				{open ? (
					<ExactRequest input={input} />
				) : (
					<Text as="div" size="sm" className="wrap-anywhere">
						<RequestValue value={input} depth={0} />
					</Text>
				)}
			</section>
			<Button
				variant="ghost"
				size="sm"
				aria-expanded={open}
				aria-controls={bodyId}
				onClick={() => setOpen(!open)}
				className={cn("self-start", reviewInDialogOnPhone && "max-md:hidden")}
			>
				{open ? "Show less" : "Show more"}
				{open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
			</Button>
		</Stack>
	);
}

/** Show the same request and destination in a chat and on the approvals page. */
export function ApprovalDestination({
	botName,
	call,
	connectorUrl,
	connectorChanged,
}: {
	botName: string;
	call: ToolCallPart;
	connectorUrl?: string | null | undefined;
	connectorChanged?: boolean | undefined;
}) {
	const { browserUrl, gitHub, projectAccess, briefDestination, routineTimeZone } =
		call.approval ?? {};
	const waiting = call.approval?.status === "pending";
	if (waiting && connectorChanged) {
		return (
			<Text as="p" size="sm" tone="warning" className="mb-2 wrap-anywhere">
				This connector changed after {botName} asked. Choosing Allow closes this request and tells{" "}
				{botName} why. Ask {botName} to try again.
			</Text>
		);
	}
	const address = browserUrl ?? connectorUrl;
	const gitHubLines = gitHub && (gitHub.baseBranch || gitHub.reviewCommit);
	const routineMessage = routineChangeMessage(call);
	if (
		!projectAccess &&
		!address &&
		!gitHubLines &&
		!briefDestination &&
		!routineMessage &&
		!routineTimeZone
	)
		return null;
	return (
		<Text as="div" size="sm" tone="muted" className="mb-2 space-y-1 wrap-anywhere">
			{waiting && projectAccess?.botChanged && (
				<p>{botName}’s model or instructions changed. Please review this request.</p>
			)}
			{projectAccess && (
				<>
					{call.tool === "workspace_guide" && (
						<p>
							Check unread mentions, pending approvals and failing automations in your direct chats
							with {botName}
							{projectAccess.projects && <> and in {projectAccess.projects}</>}.
						</p>
					)}
					{call.tool !== "workspace_guide" && projectAccess.projects && (
						<p>In {projectAccess.projects}.</p>
					)}
					{waiting && <p>Allow applies only to this request.</p>}
				</>
			)}
			{briefDestination && (
				<p>
					Starts a chat with {briefDestination.botName} in{" "}
					{briefDestination.projectName ?? `${briefDestination.botName}'s own chats`}
				</p>
			)}
			{routineMessage && <p>{routineMessage}</p>}
			{routineTimeZone && <p>Runs in the {timeZonePlace(routineTimeZone)} time zone.</p>}
			{address && (
				<p>
					{browserUrl ? "On the page" : "Sends to"} {address}
				</p>
			)}
			{browserUrl && waiting && (
				<Text as="p" tone="warning">
					Allowing this lets {botName} act anywhere on this page, which may change before you
					decide.
				</Text>
			)}
			{gitHub?.baseBranch && <p>Base branch {gitHub.baseBranch}</p>}
			{gitHub?.reviewCommit && <p>Reviews commit {gitHub.reviewCommit.slice(0, 7)}</p>}
		</Text>
	);
}

/** Show the complete proposal beside its audience, preserving line breaks in a first message. */
export function ReviewRequest({ call }: { call: ToolCallPart }) {
	const visibility = call.approval?.instructionVisibility;
	const { input } = call;
	if (call.approval?.briefDestination && isRecord(input) && typeof input.brief === "string") {
		return (
			<Surface
				variant="muted"
				padding={3}
				radius="lg"
				className="max-h-tool-input overflow-y-auto wrap-anywhere"
			>
				<Stack gap={1}>
					{typeof input.title === "string" && <Text weight="medium">{input.title}</Text>}
					<Text size="xs" tone="muted">
						First message
					</Text>
					<Text as="p" size="sm" className="whitespace-pre-wrap">
						{input.brief}
					</Text>
				</Stack>
			</Surface>
		);
	}
	if (
		visibility &&
		isRecord(input) &&
		typeof input.instructions === "string" &&
		typeof input.description === "string"
	) {
		return (
			<InstructionReview
				visibility={visibility}
				instructions={input.instructions}
				description={input.description}
			/>
		);
	}
	return <ExactRequest input={input} />;
}

/** Keep the original keys and JSON types visible, including null and empty strings. */
function ExactRequest({ input }: { input: ToolCallPart["input"] }) {
	return (
		<Surface variant="muted" padding={3} radius="lg">
			<pre className="whitespace-pre-wrap wrap-anywhere">
				<Text size="xs">{JSON.stringify(input, null, 2)}</Text>
			</pre>
		</Surface>
	);
}

/**
 * Allow and Deny, and what went wrong if answering failed. Deny is neutral:
 * refusing is not a danger. Pinned along a phone's foot they are two halves,
 * Deny first, so Allow is under the thumb.
 */
export function Answer({
	pending,
	error,
	onDecide,
	actionLabel,
	instructionVisibility,
	projectBot,
	pinned = false,
}: {
	pending: boolean;
	error: Error | null;
	onDecide: (decision: Decision) => void;
	/** What would be allowed, for Allow's accessible name. */
	actionLabel: string;
	instructionVisibility?: BotVisibility | undefined;
	projectBot?: { projectId: string; botId: string } | undefined;
	pinned?: boolean;
}) {
	const publish = instructionVisibility === "draft";
	const allow = (
		<Button
			disabled={pending}
			onClick={() => onDecide(publish ? "publish" : "allow_once")}
			aria-label={instructionVisibility ? undefined : `Allow: ${actionLabel}`}
		>
			{publish ? "Approve and publish" : instructionVisibility ? "Approve update" : "Allow"}
		</Button>
	);
	const deny = (
		<Button
			variant="secondary"
			disabled={pending}
			onClick={() => onDecide("deny")}
			aria-label={instructionVisibility ? undefined : `Deny: ${actionLabel}`}
		>
			{instructionVisibility ? "Keep editing" : "Deny"}
		</Button>
	);
	const decisions = pinned ? (
		<DialogActions>
			{deny}
			{allow}
		</DialogActions>
	) : (
		<Row wrap gap={2}>
			{allow}
			{deny}
		</Row>
	);
	return (
		<fieldset className="min-w-0 shrink-0">
			<legend className="sr-only">Answer this request</legend>
			{error && (
				<div className={cn("mb-2", pinned && "px-4")}>
					<Alert variant="destructive" className="wrap-anywhere">
						{failureMessage(error)}
					</Alert>
				</div>
			)}
			{projectBot ? (
				<ProjectBrief {...projectBot} deny={deny} pinned={pinned}>
					{decisions}
				</ProjectBrief>
			) : (
				decisions
			)}
		</fieldset>
	);
}

/** Adding the recipient is a separate decision. Never start the chat on a Manager's approval. */
function ProjectBrief({
	projectId,
	botId,
	children,
	deny,
	pinned,
}: {
	projectId: string;
	botId: string;
	children: ReactNode;
	deny: ReactNode;
	pinned: boolean;
}) {
	const projects = useProjects();
	const members = useProjectBots(projectId);
	const workspace = useBots();
	if (members.data?.some((bot) => bot.id === botId)) return children;
	const project = projects.data?.find((one) => one.id === projectId && one.isMember);
	const bot = workspace.bots?.find(
		(one) => one.id === botId && one.visibility === "public" && one.permissions.talk,
	);
	const failed = [members, projects, workspace].find((query) => query.error);
	return (
		<div className={pinned ? "p-4" : undefined}>
			<Stack gap={2} align="start">
				{project && bot && members.data ? (
					<ProjectMention project={project} target={botParticipantOf(bot)} />
				) : failed ? (
					<Alert variant="destructive">
						<Row wrap gap={2}>
							<Text>Couldn’t check project membership.</Text>
							<Button size="sm" variant="secondary" onClick={() => void failed.refetch()}>
								Try again
							</Button>
						</Row>
					</Alert>
				) : (
					<Text size="sm" role="status">
						{projects.isPending || members.isPending || workspace.isPending
							? "Checking project membership…"
							: "This bot is unavailable in the project."}
					</Text>
				)}
				{deny}
			</Stack>
		</div>
	);
}

type Fields = [string, unknown][];

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A value's named fields in order, or nothing when it is not a record of them. */
function parseFields(value: unknown): Fields | undefined {
	if (!isRecord(value)) return undefined;
	const fields = Object.entries(value);
	return fields.length > 0 ? fields : undefined;
}

/** A list with nothing structured in it, shown as one value rather than laid out as entries. */
function isPlainList(value: unknown): value is unknown[] {
	return Array.isArray(value) && value.every((item) => item === null || typeof item !== "object");
}

/** A list with records in it, which is laid out as entries rather than in a row. */
function isRecordList(value: unknown): value is unknown[] {
	return Array.isArray(value) && value.length > 0 && !isPlainList(value);
}

/** Past this depth a value is written as JSON rather than nested any further. */
const MAX_DEPTH = 3;

/** Bound the preview. Show more and Review open the exact input with every entry. */
const PREVIEW_ENTRIES = 10;

/** The preview contains no controls because a long request clips its later rows. */
function RequestValue({ value, depth }: { value: unknown; depth: number }) {
	if (isRecordList(value)) {
		if (depth >= MAX_DEPTH) return <ExactRequest input={value} />;
		return <Entries entries={value.slice(0, PREVIEW_ENTRIES)} depth={depth} />;
	}
	if (isRecord(value)) {
		const fields = Object.entries(value);
		if (depth >= MAX_DEPTH || !fields.length) return <ExactRequest input={value} />;
		return <FieldList fields={fields} depth={depth} />;
	}
	return <PlainValue value={value} />;
}

/** Keep labels aligned across rows. Nested fields use the full width below their label. */
function FieldList({ fields, depth }: { fields: Fields; depth: number }) {
	return (
		<dl className="grid grid-cols-capped-label gap-x-3 gap-y-0.5 wrap-anywhere">
			{fields.map(([key, value]) => {
				const nested = hasStructure(value);
				return (
					<div key={key} className="col-span-2 grid min-w-0 grid-cols-subgrid">
						<dt className={cn("min-w-0", nested && "col-span-2")}>
							<Text tone="muted">
								{wordsFromKey(key)}
								{nested &&
									Array.isArray(value) &&
									` (${formatCount(value.length, "entry", "entries")})`}
							</Text>
						</dt>
						<dd className={cn("min-w-0", nested && "col-span-2 pl-3")}>
							{nested ? (
								<RequestValue value={value} depth={depth + 1} />
							) : (
								<PlainValue value={value} />
							)}
						</dd>
					</div>
				);
			})}
		</dl>
	);
}

/** Whether a value has fields or records inside, and so is laid out under its name. */
function hasStructure(value: unknown): boolean {
	return isRecordList(value) || parseFields(value) !== undefined;
}

/**
 * Records as numbered entries. Records that all share the same few fields are
 * a table, so those fields are named once rather than on every entry.
 */
function Entries({ entries, depth }: { entries: unknown[]; depth: number }) {
	const columns = findSharedColumns(entries);
	if (columns) return <EntryTable columns={columns} rows={entries as Record<string, unknown>[]} />;
	return (
		<ol className="flex flex-col gap-2">
			{entries.map((entry, index) => (
				// Entries have no identity of their own beyond where they sit.
				// biome-ignore lint/suspicious/noArrayIndexKey: the list never reorders
				<li key={index} className="flex gap-2.5">
					<EntryNumber>{index + 1}</EntryNumber>
					<div className="min-w-0 flex-1">
						{isSmallRecord(entry) ? (
							<SmallRecord fields={entry} />
						) : (
							<RequestValue value={entry} depth={depth + 1} />
						)}
					</div>
				</li>
			))}
		</ol>
	);
}

/** The fields every entry has, in the same order, when they are few and flat enough for a table. */
function findSharedColumns(entries: unknown[]): string[] | undefined {
	const [first] = entries;
	if (!isSmallRecord(first)) return undefined;
	const columns = Object.keys(first);
	const shared = entries.every(
		(entry) =>
			isSmallRecord(entry) &&
			Object.keys(entry).length === columns.length &&
			columns.every((column) => column in entry),
	);
	return shared ? columns : undefined;
}

function EntryTable({ columns, rows }: { columns: string[]; rows: Record<string, unknown>[] }) {
	return (
		<Table className="table-fixed">
			<TableHeader>
				<TableRow>
					<TableHead scope="col" className="w-9">
						<span className="sr-only">Number</span>
					</TableHead>
					{columns.map((column) => (
						<TableHead key={column} scope="col" className="whitespace-normal wrap-anywhere">
							{wordsFromKey(column)}
						</TableHead>
					))}
				</TableRow>
			</TableHeader>
			<TableBody>
				{rows.map((row, index) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: rows are where they sit, and never reorder
					<TableRow key={index}>
						<TableCell>
							<EntryNumber>{index + 1}</EntryNumber>
						</TableCell>
						{columns.map((column) => (
							<TableCell key={column} className="whitespace-normal wrap-anywhere">
								<PlainValue value={row[column]} />
							</TableCell>
						))}
					</TableRow>
				))}
			</TableBody>
		</Table>
	);
}

function EntryNumber({ children }: { children: ReactNode }) {
	return (
		<Text size="xs" tone="muted" tabularNumbers align="end" className="block w-5 shrink-0">
			{children}
		</Text>
	);
}

/** A record this small and flat reads best on one line, which is most list entries. */
const SMALL_RECORD_FIELDS = 4;

function isSmallRecord(value: unknown): value is Record<string, unknown> {
	const fields = parseFields(value);
	return (
		fields !== undefined &&
		fields.length <= SMALL_RECORD_FIELDS &&
		fields.every(([, field]) => !hasStructure(field))
	);
}

/** A small flat record on one line: each field's name, then its value. */
function SmallRecord({ fields }: { fields: Record<string, unknown> }) {
	return (
		<Text as="p" leading="auto">
			{Object.entries(fields).map(([key, value], index) => (
				<Fragment key={key}>
					<Text tone="muted">
						{index > 0 && ", "}
						{wordsFromKey(key)}
					</Text>{" "}
					<PlainValue value={value} />
				</Fragment>
			))}
		</Text>
	);
}

/** Keep list boundaries exact even when an entry contains a comma. */
function PlainValue({ value }: { value: unknown }) {
	if (Array.isArray(value) && value.length === 0) return <Text tone="muted">None</Text>;
	if (isPlainList(value)) {
		return <code className="whitespace-pre-wrap wrap-anywhere">{JSON.stringify(value)}</code>;
	}
	if (value === null || value === undefined || value === "") return <Text tone="muted">Empty</Text>;
	if (typeof value === "boolean") return <Text tone="muted">{value ? "Yes" : "No"}</Text>;
	if (typeof value === "number") return <Text tabularNumbers>{value}</Text>;
	if (parseFields(value) === undefined && typeof value === "object")
		return <Text tone="muted">None</Text>;
	return <Text className="whitespace-pre-wrap wrap-anywhere">{String(value)}</Text>;
}
