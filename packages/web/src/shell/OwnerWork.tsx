import {
	Check,
	ChevronDown,
	ChevronRight,
	Clock12,
	Hand,
	MessageCircle,
	Reply,
	RotateCcw,
	Zap,
} from "@nitric/suga-icons";
import type { ChatStatus, ListedChat, ListedRun, Participant, RunMark } from "@sugabots/contracts";
import { cn } from "cn";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useProjectRuns } from "@/lib/automations.ts";
import { lastMovedAt, needsViewer, useProjectChats, useSetResolved } from "@/lib/chats.ts";
import { formatListTime } from "@/lib/list-time.ts";
import { useMediaQuery } from "@/lib/media.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useNow } from "@/lib/now.ts";
import {
	OwnerLink,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { useSession } from "@/lib/session.ts";
import { useHideSidebar } from "@/lib/sidebar-open.tsx";
import { outcomeOf, RUN_OUTCOME_LABELS, RunStatus } from "@/screens/AutomationRun.tsx";
import { ParticipantFaces } from "@/screens/ParticipantFaces.tsx";
import { formatElapsed } from "@/screens/tool-activity.ts";
import { ChatContextMenu } from "@/shell/ChatContextMenu.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import {
	SidebarGroup,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarSeparator,
} from "@/ui/primitives/sidebar.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** How many of a section's chats or runs show before Show more. */
const ENTRIES_SHOWN = 8;

/**
 * Chats show who took part, the message count and the last activity. Runs and
 * resolved work start folded unless selected or a run needs attention.
 */
export function OwnerWork({
	owner,
	work,
	selectedChatId,
	phone = false,
}: {
	owner: ResourceOwner;
	work: ReturnType<typeof useOwnerWork>;
	/** The chat open, marked in the list. */
	selectedChatId: string | undefined;
	/** Give chat links and their actions separate touch targets on a phone. */
	phone?: boolean;
}) {
	const memberId = useSession().user?.id;
	const canHover = useMediaQuery("(hover: hover)") && !phone;
	const now = useNow(MINUTE_MS);
	// Show chats as soon as possible. Runs and resolved work follow them.
	if (work.chatsPending) return <WorkLoading label="Loading chats" />;
	const open = work.chats
		.filter((row) => row.chat.resolvedAt === null)
		.toSorted((a, b) => lastMovedAt(b) - lastMovedAt(a));
	const runs = work.runs.filter((run) => run.resolvedAt === null);
	const resolved: Work[] = [
		...work.chats.filter((row) => row.chat.resolvedAt !== null),
		...work.runs.filter((run) => run.resolvedAt !== null),
	].toSorted((a, b) => movedAt(b) - movedAt(a));

	if (
		!work.retryChats &&
		!work.retryRuns &&
		!work.runsPending &&
		!work.chats.length &&
		!work.runs.length
	) {
		return (
			<Row gap={2} className="mx-4 my-3">
				<Text tone="muted">
					<MessageCircle />
				</Text>
				<Text size="sm" tone="muted">
					No chats yet
				</Text>
			</Row>
		);
	}

	function entry(item: Work) {
		const chatId = chatIdOf(item);
		return (
			<WorkEntry
				key={chatId}
				owner={owner}
				item={item}
				memberId={memberId}
				mark={work.runMarks.get(chatId)}
				selected={chatId === selectedChatId}
				canHover={canHover}
				now={now}
			/>
		);
	}

	return (
		<>
			{open.length > 0 && (
				<WorkSection
					title="Chats"
					icon={<MessageCircle />}
					entries={open}
					selectedChatId={selectedChatId}
					phone={phone}
				>
					{entry}
				</WorkSection>
			)}
			{work.retryChats && (
				<Stack gap={1} align="start" className="mx-4 my-3">
					<Text size="sm" tone="muted">
						Couldn't load these chats.
					</Text>
					<Button variant="outline" size="sm" onClick={work.retryChats}>
						Retry chats
					</Button>
				</Stack>
			)}
			{runs.length > 0 && (
				<WorkSection
					title="Automation runs"
					icon={<Zap />}
					entries={runs}
					selectedChatId={selectedChatId}
					phone={phone}
					hasNews={runs.some((run) => work.runMarks.has(run.chatId))}
				>
					{entry}
				</WorkSection>
			)}
			{work.retryRuns && (
				<Stack gap={1} align="start" className="mx-4 my-3">
					<Text size="sm" tone="muted">
						Couldn't load all automation runs.
					</Text>
					<Button variant="outline" size="sm" onClick={work.retryRuns}>
						Retry automation runs
					</Button>
				</Stack>
			)}
			{work.runsPending && !runs.length && <WorkLoading label="Loading automation runs" />}
			{!work.runsPending && resolved.length > 0 && (
				<>
					<SidebarSeparator />
					<WorkSection
						title="Resolved"
						icon={<Check />}
						entries={resolved}
						selectedChatId={selectedChatId}
						phone={phone}
					>
						{entry}
					</WorkSection>
				</>
			)}
		</>
	);
}

/** Match a title and two-line chat rows, without adding focusable destinations. */
function WorkLoading({ label }: { label: string }) {
	return (
		<div role="status" aria-label={label} aria-busy="true" data-page-loading="" className="m-4">
			<Stack gap={4}>
				<Text size="sm" tone="muted">
					{label}…
				</Text>
				{[1, 2, 3].map((row) => (
					<Stack key={row} gap={1}>
						<Skeleton className="h-4 w-3/4" />
						<Skeleton className="h-3 w-1/2" />
					</Stack>
				))}
			</Stack>
		</div>
	);
}

type Work = ListedChat | ListedRun;

function chatIdOf(item: Work): string {
	return "chat" in item ? item.chat.id : item.chatId;
}

function movedAt(item: Work): number {
	return "chat" in item ? lastMovedAt(item) : Date.parse(item.lastMovedAt);
}

/** A link from workspace search can open a chat beyond the first page or inside a folded group. */
function WorkSection({
	title,
	icon,
	entries,
	selectedChatId,
	phone,
	hasNews = false,
	children,
}: {
	title: "Chats" | "Automation runs" | "Resolved";
	icon: ReactNode;
	entries: readonly Work[];
	selectedChatId: string | undefined;
	phone: boolean;
	hasNews?: boolean;
	children: (entry: Work) => ReactNode;
}) {
	const selectedIndex = entries.findIndex((item) => chatIdOf(item) === selectedChatId);
	const [open, setOpen] = useState(title === "Chats" || hasNews || selectedIndex >= 0);
	const [allShown, setAllShown] = useState(false);
	const limit = Math.max(ENTRIES_SHOWN, selectedIndex + 1);
	const shown = allShown ? entries : entries.slice(0, limit);
	const Chevron = open ? ChevronDown : ChevronRight;
	const selected = selectedIndex >= 0 ? selectedChatId : undefined;
	useEffect(() => {
		if (selected || hasNews) setOpen(true);
	}, [selected, hasNews]);

	return (
		<Collapsible role="region" aria-label={title} open={open} onOpenChange={setOpen}>
			<SidebarGroup>
				<Heading level={2} variant="label">
					<SidebarGroupLabel
						render={<CollapsibleTrigger />}
						className={phone ? "min-h-11 w-full gap-1.5" : "w-full gap-1.5"}
					>
						{icon}
						{title}
						<Chevron aria-hidden />
						<Text tabularNumbers className="ms-auto">
							{entries.length}
						</Text>
					</SidebarGroupLabel>
				</Heading>
				<CollapsibleContent>
					<SidebarMenu className="gap-1">
						{shown.map(children)}
						{entries.length > limit && (
							<li>
								<Button
									variant="ghost"
									size={phone ? "lg" : "sm"}
									aria-expanded={allShown}
									onClick={() => setAllShown(!allShown)}
								>
									{allShown ? "Show fewer" : `Show ${entries.length - limit} more`}
								</Button>
							</li>
						)}
					</SidebarMenu>
				</CollapsibleContent>
			</SidebarGroup>
		</Collapsible>
	);
}

/**
 * The chats of a bot or project, resolved ones among them,
 * and the latest runs of its automations, with whether one of its automations
 * is failing (see `AutomationListStatus.failing`).
 */
export function useOwnerWork(owner: ResourceOwner) {
	const projectId = resourceProjectId(owner);
	const list = useProjectChats(projectId);
	const openRuns = useProjectRuns(projectId, "open");
	const resolvedRuns = useProjectRuns(projectId, "resolved");
	// A cached run can outlive the member's access to its project.
	const runLists = list.data ? [openRuns, resolvedRuns] : [];
	const failed = runLists.filter((runs) => runs.isLoadingError);
	// Without how it stands, for somebody who may not read its runs, one that paused itself is still failing.
	const automationFailing = (list.data?.automations ?? []).some(
		(row) => row.status?.failing ?? row.automation.pausedAfterFailures,
	);
	return {
		chats: list.data?.chats ?? [],
		chatsPending: list.isPending,
		retryChats: list.isLoadingError ? () => void list.refetch() : undefined,
		runs: runLists.flatMap((runs) => runs.data ?? []),
		runMarks: new Map(list.data?.runs.map((mark) => [mark.chatId, mark])),
		runsPending: runLists.some((runs) => runs.isPending),
		retryRuns: failed.length
			? () => {
					for (const runs of failed) void runs.refetch();
				}
			: undefined,
		automationFailing,
	};
}

/**
 * Chats and runs open the same way. The action beside the link and the context
 * menu share a mutation, so both wait while a change is in progress.
 */
function WorkEntry({
	item,
	owner,
	memberId,
	mark,
	selected,
	canHover,
	now,
}: {
	item: Work;
	owner: ResourceOwner;
	memberId: string | undefined;
	mark: RunMark | undefined;
	selected: boolean;
	canHover: boolean;
	now: number;
}) {
	const hideSidebar = useHideSidebar();
	const row = useRef<HTMLLIElement>(null);
	useEffect(() => {
		if (selected) row.current?.scrollIntoView({ block: "nearest" });
	}, [selected]);
	const isChat = "chat" in item;
	const chatId = chatIdOf(item);
	const title = isChat ? item.chat.title : item.automationName;
	const resolved = (isChat ? item.chat.resolvedAt : item.resolvedAt) !== null;
	const unread = resolved ? 0 : isChat ? item.unreadMessages : (mark?.unreadMessages ?? 0);
	const setResolved = useSetResolved(chatId, isChat ? undefined : resourceProjectId(owner));
	const action = resolved ? "Reopen" : "Resolve";
	const mayResolve = resourcePermissions(owner).resolveChats;
	const showActionOnTouch = mayResolve && !canHover;
	const participants = isChat ? participantsShown(item, owner) : [];
	const faces = participants.length > 0 && (
		<ParticipantFaces
			participants={participants}
			shown={resolved ? 1 : 4}
			size={16}
			surface={selected ? "var(--sidebar-accent)" : "var(--sidebar)"}
			namesInTooltip
		/>
	);
	const talking = namesOf(participants, memberId);
	const at = new Date(movedAt(item));
	const lastActivity = at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
	const details = (
		<Stack gap={1} className="min-w-0 wrap-anywhere">
			<Text weight="medium">{title}</Text>
			{isChat && needsViewer(item) && (
				<Text>{item.needsApproval ? "Needs you to approve" : "Needs you to reply"}</Text>
			)}
			<SpacedText
				parts={[
					talking,
					isChat && formatCount(item.messageCount, "message", "messages"),
					lastActivity,
				]}
			/>
		</Stack>
	);
	const name = (
		<Text
			tone={resolved && !selected ? "muted" : undefined}
			weight={unread > 0 ? "semibold" : selected ? "medium" : undefined}
			className="min-w-0 flex-1 truncate"
		>
			{title}
			{unread > 0 && (
				<span className="sr-only">{formatCount(unread, "unread message", "unread messages")}</span>
			)}
		</Text>
	);
	const time = (
		<Text
			tone="muted"
			size="xs"
			tabularNumbers
			align="end"
			className={cn(
				showActionOnTouch
					? "order-last ms-auto shrink-0"
					: "col-start-2 row-start-1 min-w-6 justify-self-end",
				showActionOnTouch && resolved && "@max-[10rem]:sr-only",
			)}
		>
			<time dateTime={at.toISOString()}>
				<span className="sr-only">Last activity {lastActivity}</span>
				<span
					aria-hidden
					className={cn(
						mayResolve &&
							canHover &&
							"group-focus-within/menu-item:invisible group-hover/menu-item:invisible",
					)}
				>
					{isChat ? formatListTime(at, new Date(now)) : formatElapsedMinutes(now - at.getTime())}
				</span>
			</time>
		</Text>
	);

	return (
		<ChatContextMenu
			chatId={chatId}
			owner={owner}
			name={isChat ? title : undefined}
			unread={unread > 0}
			resolved={resolved}
			setResolved={setResolved}
		>
			<SidebarMenuItem
				ref={row}
				className="@container/entry grid auto-cols-max grid-cols-1 items-center gap-x-2"
			>
				{/* Let the content set the height so the status can wrap. The action replaces the time. */}
				<SidebarMenuButton
					render={<OwnerLink owner={owner} to={{ page: "chat", chatId }} />}
					size={null}
					isActive={selected}
					tooltip={{
						children: details,
						side: canHover ? "right" : "top",
						align: "start",
						hidden: false,
					}}
					className="col-span-2 col-start-1 row-start-1 grid min-w-0 grid-cols-subgrid gap-y-1 self-stretch"
					aria-current={selected ? "page" : undefined}
					onDoubleClick={hideSidebar}
				>
					{resolved ? (
						<Row gap={2} className="@container min-w-0">
							<span className="flex @max-[11rem]/entry:hidden">
								{!isChat ? <Zap /> : faces || <MessageCircle />}
							</span>
							{name}
							{showActionOnTouch && time}
						</Row>
					) : (
						name
					)}
					{!showActionOnTouch && time}
					{!resolved && (
						<Row
							gap={1.5}
							wrap={isChat}
							className={cn(
								"@container col-start-1 row-start-2 min-h-6 min-w-0",
								!showActionOnTouch && "col-span-2",
							)}
						>
							{showActionOnTouch && time}
							{isChat ? (
								<ChatDetails row={item} faces={faces} talking={talking} />
							) : (
								<RunDetails run={item} mark={mark} />
							)}
						</Row>
					)}
				</SidebarMenuButton>
				{mayResolve && (
					<span
						className={cn(
							"col-start-2 row-start-1 z-10 flex justify-self-end",
							!resolved && "self-start",
							// The negative margin on sr-only would push the hidden action past the list's edge.
							canHover
								? "sr-only m-0 justify-end group-focus-within/menu-item:not-sr-only group-hover/menu-item:not-sr-only"
								: "size-11 items-center justify-center",
						)}
					>
						<IconButton
							label={action}
							aria-label={`${action}: ${title}`}
							side="top"
							size="icon-xs"
							className={cn(
								// The button moves when pressed, so a target stretched to its parent would shrink mid-tap.
								canHover ? "me-1.5" : "relative after:absolute after:aspect-square after:w-11",
								canHover && !resolved && "mt-1.5",
							)}
							disabled={setResolved.isPending}
							onClick={() => setResolved.mutate(!resolved)}
						>
							{resolved ? <RotateCcw className="size-4" /> : <Check className="size-4" />}
						</IconButton>
					</span>
				)}
			</SidebarMenuItem>
		</ChatContextMenu>
	);
}

/** Leave space for the status in narrow columns. Long timers and extra labels can wrap. */
function ChatDetails({
	row,
	faces,
	talking,
}: {
	row: ListedChat;
	faces: ReactNode;
	talking: string;
}) {
	const needsYou = needsViewer(row);
	const status = row.status;
	return (
		<>
			<span className="sr-only">{talking || "No one yet"}</span>
			{faces && (
				<span
					className={status || needsYou ? "flex @max-[12rem]:hidden" : "flex @max-[10rem]:hidden"}
				>
					{faces}
				</span>
			)}
			<MessageCount count={row.messageCount} />
			{needsYou && <NeedsYouLabel approval={row.needsApproval} />}
			{status && (!needsYou || status.kind === "replied") && <ChatStatusLabel status={status} />}
		</>
	);
}

function RunDetails({ run, mark }: { run: ListedRun; mark?: RunMark }) {
	if (mark?.needsApproval || mark?.mentionsYou)
		return <NeedsYouLabel approval={mark.needsApproval} />;
	const outcome = outcomeOf(run.state, run.posted);
	if (outcome === "posted" || outcome === "nothingToReport") {
		return (
			<Text tone="muted" size="xs">
				{RUN_OUTCOME_LABELS[outcome]}
			</Text>
		);
	}
	return <RunStatus outcome={outcome} />;
}

/**
 * Who has written in a chat lately, as its row shows them. A bot's own list
 * leaves the bot out, as every chat in it is with that bot.
 */
function participantsShown(row: ListedChat, owner: ResourceOwner): readonly Participant[] {
	if (!("bot" in owner)) return row.participants;
	return row.participants.filter(
		(participant) => !(participant.kind === "bot" && participant.id === owner.bot.id),
	);
}

/** The names of `participants`, joined with commas, the viewer `memberId` named as You. */
function namesOf(participants: readonly Participant[], memberId: string | undefined): string {
	return participants
		.map((participant) => (participant.id === memberId ? "You" : participant.name))
		.join(", ");
}

/** An active reply counts seconds. Waiting on an approval counts minutes. */
function ChatStatusLabel({ status }: { status: ChatStatus }) {
	if (status.kind === "replied") {
		return (
			<Text size="xs" tone="muted" className="inline-flex min-w-0 items-center gap-1">
				<Reply aria-hidden />
				Replied
			</Text>
		);
	}
	const working = status.kind === "working";
	return (
		<Text
			size="xs"
			tone={working ? "foreground" : "muted"}
			tabularNumbers
			className="inline-flex min-w-0 items-center gap-1"
		>
			<span className="flex @max-[10rem]:hidden">
				{working ? <Spinner aria-hidden /> : <Clock12 aria-hidden />}
			</span>
			<span className="truncate">
				{working ? "Working" : "Waiting"} <Elapsed since={status.since} inSeconds={working} />
			</span>
		</Text>
	);
}

/** Name what the member needs to do for a screen reader. */
function NeedsYouLabel({ approval }: { approval: boolean }) {
	return (
		<Text size="xs" weight="medium" className="inline-flex min-w-0 items-center gap-1">
			<Text tone="warning">
				<Hand aria-hidden />
			</Text>
			<span className="truncate">
				Needs you<span className="sr-only">{approval ? " to approve" : " to reply"}</span>
			</span>
		</Text>
	);
}

/**
 * How long since `since`, an ISO time, counting up while shown: as "20m", or
 * `inSeconds` as "12s", then "1m 5s".
 */
function Elapsed({ since, inSeconds = false }: { since: string; inSeconds?: boolean }) {
	const now = useNow(inSeconds ? SECOND_MS : MINUTE_MS);
	const elapsedMs = now - Date.parse(since);
	return <>{inSeconds ? formatElapsed(elapsedMs) : formatElapsedMinutes(elapsedMs)}</>;
}

const SECOND_MS = 1_000;

const MINUTE_MS = 60_000;

const MINUTES_IN_HOUR = 60;
const HOURS_IN_DAY = 24;

/** `ms` as a status line counts it: "<1m", "20m", "3h", then "2d", each rounded down. */
function formatElapsedMinutes(ms: number): string {
	const minutes = Math.floor(ms / MINUTE_MS);
	if (minutes < 1) return "<1m";
	if (minutes < MINUTES_IN_HOUR) return `${minutes}m`;
	const hours = Math.floor(minutes / MINUTES_IN_HOUR);
	if (hours < HOURS_IN_DAY) return `${hours}h`;
	return `${Math.floor(hours / HOURS_IN_DAY)}d`;
}

/** How many messages a chat holds, as a quiet count with a speech mark. */
function MessageCount({ count }: { count: number }) {
	return (
		<Text size="xs" tone="muted" tabularNumbers className="inline-flex shrink-0 items-center gap-1">
			<MessageCircle aria-hidden />
			<span aria-hidden>{count}</span>
			<span className="sr-only">{formatCount(count, "message", "messages")}</span>
		</Text>
	);
}
