import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronUp,
	Expand,
	Sliders,
	X,
} from "@nitric/suga-icons";
import type {
	BotParticipant,
	ChatDetails,
	Message,
	ToolApprovalDecision,
	ToolCallPart,
} from "@sugabots/contracts";
import { cn } from "cn";
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { builtInRequest } from "@/lib/approval-tool-source.ts";
import {
	awaitedApprovers,
	closedApprovalMessage,
	mayAnswer,
	routineChangeMessage,
} from "@/lib/approvals.ts";
import { useBot } from "@/lib/bots.ts";
import { useReviewToolCall } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import {
	type MarkedConnector,
	useApprovalConnector,
	useMarkedConnectors,
} from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { formatCount } from "@/lib/name-list.ts";
import { timeZonePlace } from "@/lib/time-zones.ts";
import { connectorLabel, splitToolKey, stepLabel, wordsFromKey } from "@/lib/tool-names.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { ButtonGroup, ButtonGroupSeparator } from "@/ui/primitives/button-group.tsx";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/ui/primitives/card.tsx";
import { Dialog, DialogClose, DialogDescription, DialogTrigger } from "@/ui/primitives/dialog.tsx";
import { DialogActions, DialogPanel, DialogTitleBar } from "@/ui/primitives/dialog-panel.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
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
import { keepDraftFocus } from "./ChatComposer.tsx";
import { ProjectAccessDialog } from "./DirectChatAccess.tsx";
import { InstructionReview } from "./InstructionReview.tsx";
import { awaitsApproval } from "./tool-activity.ts";

type Asker = Pick<BotParticipant, "name" | "color" | "eyes" | "shape"> & { id?: string };
type Decision = ToolApprovalDecision["decision"] | "publish";

/** Keep one actionable request above the draft, even when a bot asks for several at once. */
export function ComposerApprovals({
	details,
	messages = details.messages,
}: {
	details: ChatDetails;
	messages?: readonly Message[];
}) {
	const [selected, select] = useState<string>();
	const { data } = useWorkspaceApprovals();
	const { projectId } = details.chat;
	// A request can predate the loaded pages. Live calls take precedence over the workspace list.
	const waiting = new Map<string, { call: ToolCallPart; bot: BotParticipant; chatId: string }>();
	for (const { call, bot, chatId } of data?.waiting ?? []) {
		if (chatId === details.chat.id) waiting.set(call.id, { call, bot, chatId });
	}
	for (const { author, parts, id, chatId } of messages) {
		if (author.kind !== "bot") continue;
		for (const call of parts) {
			if (call.type !== "tool_call") continue;
			if (awaitsApproval(call) && mayAnswer(call, id, details.permissions)) {
				waiting.set(call.id, { call, bot: author, chatId });
			} else waiting.delete(call.id);
		}
	}
	const requests = [...waiting.values()];
	const index = Math.max(
		0,
		requests.findIndex(({ call }) => call.approval?.id === selected),
	);
	const request = requests[index];
	const connectors = useMarkedConnectors(request && projectId);
	if (!request) return null;
	return (
		<ToolApprovalCard
			{...request}
			canApprove
			projectId={projectId}
			connector={connectors.get(splitToolKey(request.call.tool).handle)}
			queue={{
				index,
				count: requests.length,
				onSelect: (next) => select(requests.at(next % requests.length)?.call.approval?.id),
			}}
		/>
	);
}

/**
 * A bot's pending or withdrawn approval request in a chat. Members can review the
 * exact input in the card on desktop or in a full-screen dialog on a phone.
 */
export function ToolApprovalCard({
	call,
	bot,
	chatId,
	projectId,
	canApprove,
	connector: legacyConnector,
	queue,
}: {
	call: ToolCallPart;
	/** The bot whose reply is waiting on this. */
	bot: Asker;
	chatId: string;
	projectId?: string | null | undefined;
	/** Whether the reader may answer it. */
	canApprove: boolean;
	connector?: MarkedConnector;
	/** At the composer, keep the actions visible and open the full request in Review. */
	queue?: { index: number; count: number; onSelect: (index: number) => void };
}) {
	const approvalId = call.approval?.id;
	const review = useReviewToolCall(chatId, approvalId);
	const [reviewing, setReviewing] = useState<string>();
	const [accessSaved, setAccessSaved] = useState<string>();
	const panel = useRef<HTMLDivElement>(null);
	const answerable = awaitsApproval(call) && canApprove;
	const boundConnector = useApprovalConnector(call, projectId, answerable);
	const connector = call.approval?.connector ? boundConnector : legacyConnector;
	const { handle, name } = splitToolKey(call.tool);
	const where = handle ? connectorLabel(handle, connector?.name) : "";
	const action = stepLabel(call.tool, name);
	const webPage =
		call.tool === "web_fetch" && isRecord(call.input) && typeof call.input.url === "string"
			? call.input.url
			: undefined;
	const builtIn = builtInRequest(call.tool, bot.name);
	const instructionVisibility = call.approval?.instructionVisibility;
	const who = instructionVisibility
		? `${bot.name} suggested new instructions`
		: (builtIn?.description ?? `${bot.name} wants to use ${where || "a tool"}`);
	const mark = (
		<ConnectorMark
			markId={connector?.markId}
			name={where || action}
			icon={builtIn?.icon}
			size="sm"
		/>
	);
	const destination = (
		<ApprovalDestination
			botName={bot.name}
			call={call}
			connectorUrl={boundConnector?.url}
			connectorChanged={boundConnector?.changed}
			accessSaved={accessSaved === approvalId}
		/>
	);
	const projectAccess = answerable && call.approval?.projectAccess?.followsDirectChatSettings && (
		<RequestProjectAccess botId={bot.id} onSaved={() => setAccessSaved(approvalId)} />
	);
	const notice = call.approval?.closedBecause
		? closedApprovalMessage(call, bot.name)
		: awaitsApproval(call) && !canApprove
			? awaitedApprovers(call)
			: undefined;
	const status = notice && (
		<Text
			as="p"
			size="sm"
			tone="muted"
			role={review.error ? "status" : undefined}
			className="wrap-anywhere"
		>
			{notice}
		</Text>
	);

	const answer = {
		call,
		botName: bot.name,
		review,
		actionLabel: action,
		onSuccess: () => setReviewing(undefined),
	};

	return (
		<Dialog
			open={!!reviewing && reviewing === approvalId}
			onOpenChange={(open) => setReviewing(open ? approvalId : undefined)}
		>
			<section
				aria-label={`Approval request: ${where ? `${action} in ${where}` : action}`}
				onMouseDown={queue ? keepDraftFocus : undefined}
				className={cn("min-w-0 wrap-anywhere", queue ? "mb-2" : "max-w-md")}
			>
				<Card size="sm" className={cn(queue && "max-h-chat-approval")}>
					<Stack
						gap={queue ? 2 : 3}
						aria-live={queue ? "polite" : undefined}
						aria-atomic={!!queue}
						className={cn(queue && "min-h-0 overflow-y-auto overscroll-contain")}
					>
						<CardHeader>
							<Row wrap gap={2.5}>
								{mark}
								<Stack gap={0.5} className="min-w-0 flex-1 basis-24">
									<CardTitle>{queue && webPage ? who : action}</CardTitle>
									{!(queue && webPage) && (
										<Text size="xs" tone="muted">
											{who}
										</Text>
									)}
								</Stack>
								{queue && queue.count > 1 && (
									<Row gap={1} className="ml-auto shrink-0">
										<IconButton
											label="Previous request"
											disabled={review.sent}
											onClick={() => queue.onSelect(queue.index - 1)}
										>
											<ChevronLeft aria-hidden />
										</IconButton>
										<Text size="xs" tabularNumbers tone="muted">
											{queue.index + 1} of {queue.count}
										</Text>
										<IconButton
											label="Next request"
											disabled={review.sent}
											onClick={() => queue.onSelect(queue.index + 1)}
										>
											<ChevronRight aria-hidden />
										</IconButton>
									</Row>
								)}
							</Row>
						</CardHeader>
						{!instructionVisibility && (
							<CardContent>
								{destination}
								{queue ? (
									<Stack gap={2}>
										{webPage ? (
											<Text size="sm" className="whitespace-pre-wrap wrap-anywhere">
												{webPage}
											</Text>
										) : (
											<RequestValue value={call.input} depth={0} />
										)}
										{projectAccess}
									</Stack>
								) : (
									<FoldedRequest
										input={call.input}
										reviewInDialogOnPhone
										projectAccess={projectAccess}
									/>
								)}
							</CardContent>
						)}
					</Stack>
					<CardFooter key={approvalId} className="shrink-0 flex-col items-stretch">
						{status}
						{answerable && !instructionVisibility && (
							<div className={cn(!queue && "max-md:hidden")}>
								<Answer {...answer}>
									{queue && (
										<IconButton
											label="Review"
											render={<DialogTrigger />}
											size="icon"
											className="ml-auto"
										>
											<Expand aria-hidden />
										</IconButton>
									)}
								</Answer>
							</div>
						)}
						{(!queue || instructionVisibility) && (
							<DialogTrigger
								render={
									<Button
										size="lg"
										variant={answerable ? "default" : "secondary"}
										className={cn(!instructionVisibility && "md:hidden")}
									/>
								}
							>
								{answerable ? "Review" : "See request"}
							</DialogTrigger>
						)}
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
							{projectAccess}
						</Stack>
					</section>
				</ScrollArea>
				{answerable && <Answer {...answer} pinned />}
			</DialogPanel>
		</Dialog>
	);
}

/**
 * Opens the settings that made the bot ask, from a request the reader can
 * answer. Show it only when the request follows their direct chat settings.
 */
export function RequestProjectAccess({
	botId,
	onSaved,
}: {
	botId: string | undefined;
	onSaved: () => void;
}) {
	const bot = useBot(botId);
	if (!bot) return null;
	return (
		<ProjectAccessDialog
			bot={bot}
			stricterWarning="If the bot already used this access, saving may interrupt this reply and remove it from the chat."
			onSaved={onSaved}
		>
			<DialogTrigger render={<Button size="sm" variant="ghost" className="self-start" />}>
				<Sliders aria-hidden />
				Access to your projects
			</DialogTrigger>
		</ProjectAccessDialog>
	);
}

/** Show a few lines in the chat. The full input is always available, even for short requests. */
export function FoldedRequest({
	input,
	reviewInDialogOnPhone = false,
	projectAccess,
}: {
	input: ToolCallPart["input"];
	/** Only the chat card has a separate Review button on phones. */
	reviewInDialogOnPhone?: boolean;
	/** Opens the bot's access to the reader's projects, at the end of the row under the request. */
	projectAccess?: ReactNode;
}) {
	const bodyId = useId();
	const [open, setOpen] = useState(false);
	const request = useRef<HTMLElement>(null);
	// The input precedes the disclosure, so Tab would otherwise skip straight to Allow.
	useEffect(() => {
		if (open) request.current?.focus();
	}, [open]);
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
			<Row wrap gap={2} justify="between" className={cn(reviewInDialogOnPhone && "max-md:hidden")}>
				<Button
					variant="ghost"
					size="sm"
					aria-expanded={open}
					aria-controls={bodyId}
					onClick={() => setOpen(!open)}
				>
					{open ? "Show less" : "Show more"}
					{open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
				</Button>
				{projectAccess}
			</Row>
		</Stack>
	);
}

/** Show the same request and destination in a chat and on the approvals page. */
export function ApprovalDestination({
	botName,
	call,
	connectorUrl,
	connectorChanged,
	accessSaved = false,
}: {
	botName: string;
	call: ToolCallPart;
	connectorUrl?: string | null | undefined;
	connectorChanged?: boolean | undefined;
	/** Whether the reader saved the bot's access to their projects from this request. */
	accessSaved?: boolean;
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
					{/* Here before the message, as a live region added along with its words may not be read out. */}
					{waiting && projectAccess.followsDirectChatSettings && (
						<Text as="p" role="status" tone="foreground" weight="medium">
							{accessSaved && "Settings saved. This request still needs your answer."}
						</Text>
					)}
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

/** Instruction changes need their audience shown beside the complete proposal. */
export function ReviewRequest({ call }: { call: ToolCallPart }) {
	const visibility = call.approval?.instructionVisibility;
	const { input } = call;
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
	call,
	botName,
	review,
	actionLabel,
	onSuccess,
	children,
	pinned = false,
}: {
	call: ToolCallPart;
	botName: string;
	review: ReturnType<typeof useReviewToolCall>;
	/** What would be allowed, for Allow's accessible name. */
	actionLabel: string;
	onSuccess?: () => void;
	/** An extra control alongside the decisions in a chat. */
	children?: ReactNode;
	pinned?: boolean;
}) {
	const { instructionVisibility, canRememberWebPages } = call.approval ?? {};
	const { sent, error } = review;
	const onDecide = (decision: Decision) =>
		review.mutate({ call, decision }, onSuccess && { onSuccess });
	const publish = instructionVisibility === "draft";
	const allow = canRememberWebPages ? (
		<ButtonGroup aria-label="Allow reading web pages" className="items-center">
			<Button
				disabled={sent}
				onClick={() => onDecide("allow_once")}
				size={pinned ? "lg" : "default"}
				className={cn(pinned && "flex-1")}
			>
				Allow once
			</Button>
			<ButtonGroupSeparator />
			<DropdownMenu>
				<DropdownMenuTrigger
					aria-label="More ways to allow reading web pages"
					disabled={sent}
					render={<Button size={pinned ? "icon-lg" : "icon"} />}
				>
					<ChevronDown aria-hidden />
				</DropdownMenuTrigger>
				<DropdownMenuContent side="top" className="w-72 max-w-(--available-width)">
					<DropdownMenuItem onClick={() => onDecide("allow_chat")}>
						<Stack gap={0.5}>
							<Text weight="medium">Allow for this chat</Text>
							<Text size="xs" tone="muted" className="wrap-anywhere">
								Let {botName} read any web page in this chat.
							</Text>
						</Stack>
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => onDecide("allow_always")}>
						<Stack gap={0.5}>
							<Text weight="medium">Always allow</Text>
							<Text size="xs" tone="muted" className="wrap-anywhere">
								Any web page in your direct chats with {botName} in this workspace.
							</Text>
						</Stack>
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</ButtonGroup>
	) : (
		<Button
			disabled={sent}
			onClick={() => onDecide(publish ? "publish" : "allow_once")}
			aria-label={instructionVisibility ? undefined : `Allow: ${actionLabel}`}
		>
			{publish ? "Approve and publish" : instructionVisibility ? "Approve update" : "Allow"}
		</Button>
	);
	const deny = (
		<Button
			variant="secondary"
			disabled={sent}
			onClick={() => onDecide("deny")}
			aria-label={instructionVisibility ? undefined : `Deny: ${actionLabel}`}
		>
			{instructionVisibility ? "Keep editing" : "Deny"}
		</Button>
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
			{pinned ? (
				<DialogActions>
					{deny}
					{allow}
				</DialogActions>
			) : (
				<Row wrap gap={2}>
					{allow}
					{deny}
					{children}
				</Row>
			)}
		</fieldset>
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
