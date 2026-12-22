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
import { type ReactNode, useState } from "react";
import { useProjectRuns } from "@/lib/automations.ts";
import { lastMovedAt, needsViewer, useProjectChats, useSetResolved } from "@/lib/chats.ts";
import { fuzzySearch } from "@/lib/fuzzy-search.ts";
import { useMediaQuery } from "@/lib/media.ts";
import { formatCount } from "@/lib/name-list.ts";
import { useNow } from "@/lib/now.ts";
import {
	OwnerLink,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { noMatchesLabel } from "@/lib/search-filter.ts";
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
import { Item } from "@/ui/primitives/item.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import {
	SidebarGroup,
	SidebarGroupLabel,
	SidebarMenu,
	SidebarMenuItem,
	SidebarSeparator,
} from "@/ui/primitives/sidebar.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** How many of a section's chats or runs show before Show more. */
const ENTRIES_SHOWN = 8;

/**
 * A bot's or a project's work: its open chats, those that need the viewer
 * among them, and its automations' open runs, each newest first under a heading
 * that folds it away, and its resolved chats and runs at the foot, folded until opened.
 * A search by title or participant name unfolds everything it finds. `work` is
 * `useOwnerWork(owner)`, read once by the page that shows it.
 */
export function OwnerWork({
	owner,
	work,
	selectedChatId,
	search = "",
}: {
	owner: ResourceOwner;
	work: OwnerWorkList;
	/** The chat open, marked in the list. */
	selectedChatId: string | undefined;
	search?: string;
}) {
	const memberId = useSession().member?.id;
	const searching = search.trim() !== "";
	const canHover = useMediaQuery("(hover: hover)");
	const now = useNow(MINUTE_MS);
	// Nothing until the chats are in, rather than No chats yet, or runs the chats would push down.
	if (work.chatsPending) {
		return (
			<div role="status" aria-label="Loading chats" aria-busy="true" className="min-h-0 flex-1" />
		);
	}
	// What matches the search, by a chat's title or the names of those in it, kept in the order the lists have.
	const found = new Set<Work>([
		...fuzzySearch(
			work.chats,
			[(row) => row.chat.title, (row) => row.participants.map((one) => one.name).join(" ")],
			search,
		),
		...fuzzySearch(work.runs, [(run) => run.automationName], search),
	]);
	const chats = work.chats.filter((row) => found.has(row));
	const open = chats
		.filter((row) => row.chat.resolvedAt === null)
		.toSorted((a, b) => lastMovedAt(b) - lastMovedAt(a));
	const matchingRuns = work.runs.filter((run) => found.has(run));
	// The latest to move first, as the API lists them.
	const shownRuns = matchingRuns.filter((run) => run.resolvedAt === null);
	const resolved: Work[] = [
		...chats.filter((row) => row.chat.resolvedAt !== null),
		...matchingRuns.filter((run) => run.resolvedAt !== null),
	].toSorted((a, b) => movedAt(b) - movedAt(a));
	const nothing =
		!work.chatsFailed && !work.runsPending && chats.length === 0 && matchingRuns.length === 0;

	function entry(item: Work) {
		const chatId = "chat" in item ? item.chat.id : item.chatId;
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
		<Stack className="flex-1">
			{nothing && (
				<Row gap={2} className="mx-4 my-3" role={searching ? "status" : undefined}>
					<Text tone="muted" className="shrink-0">
						<MessageCircle aria-hidden />
					</Text>
					<Text className="min-w-0 wrap-anywhere" size="sm" tone="muted">
						{searching ? noMatchesLabel("chats", search) : "No chats yet"}
					</Text>
				</Row>
			)}
			{(open.length > 0 || work.chatsFailed) && (
				<WorkSection
					title="Chats"
					icon={<MessageCircle />}
					entries={open}
					searching={searching}
					note={work.chatsFailed ? "Couldn't load these chats." : undefined}
				>
					{entry}
				</WorkSection>
			)}
			{shownRuns.length > 0 && (
				<WorkSection
					title="Automation runs"
					icon={<Zap />}
					entries={shownRuns}
					searching={searching}
				>
					{entry}
				</WorkSection>
			)}
			{resolved.length > 0 && (
				<>
					<SidebarSeparator />
					<WorkSection
						title="Resolved"
						icon={<Check />}
						entries={resolved}
						searching={searching}
						resolved
					>
						{entry}
					</WorkSection>
				</>
			)}
		</Stack>
	);
}

type Work = ListedChat | ListedRun;

function movedAt(item: Work): number {
	return "chat" in item ? lastMovedAt(item) : Date.parse(item.lastMovedAt);
}

/** Search reveals all matches without changing which sections the member folded. */
function WorkSection({
	title,
	icon,
	entries,
	searching,
	note,
	resolved = false,
	children,
}: {
	title: string;
	icon: ReactNode;
	entries: readonly Work[];
	searching: boolean;
	note?: string;
	resolved?: boolean;
	children: (entry: Work) => ReactNode;
}) {
	const [open, setOpen] = useState(!resolved);
	const [allShown, setAllShown] = useState(false);
	const shown = allShown || searching ? entries : entries.slice(0, ENTRIES_SHOWN);
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<Collapsible
			role="region"
			aria-label={title}
			open={searching || open}
			onOpenChange={setOpen}
			disabled={searching}
		>
			<SidebarGroup>
				<Heading level={2} variant="label">
					<SidebarGroupLabel render={<CollapsibleTrigger />} className="w-full gap-1.5">
						{icon}
						{title}
						{!searching && <Chevron aria-hidden />}
						<Text tabularNumbers className="ms-auto">
							{entries.length}
						</Text>
					</SidebarGroupLabel>
				</Heading>
				<CollapsibleContent>
					<SidebarMenu className={resolved ? "max-h-72 gap-1 overflow-y-auto" : "gap-1"}>
						{shown.map(children)}
						{note && (
							<li className="px-2 py-1">
								<Text as="p" size="sm" tone="muted">
									{note}
								</Text>
							</li>
						)}
						{!searching && entries.length > ENTRIES_SHOWN && (
							<li>
								<Button
									variant="ghost"
									size="sm"
									aria-expanded={allShown}
									onClick={() => setAllShown(!allShown)}
								>
									{allShown ? "Show fewer" : `Show ${entries.length - ENTRIES_SHOWN} more`}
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
export function useOwnerWork(owner: ResourceOwner): OwnerWorkList {
	const list = useProjectChats(resourceProjectId(owner));
	const openRuns = useProjectRuns(resourceProjectId(owner), "open");
	const resolvedRuns = useProjectRuns(resourceProjectId(owner), "resolved");
	// Without how it stands, for somebody who may not read its runs, one that paused itself is still failing.
	const automationFailing = (list.data?.automations ?? []).some(
		(row) => row.status?.failing ?? row.automation.pausedAfterFailures,
	);
	return {
		chats: list.data?.chats ?? [],
		chatsPending: list.isPending,
		chatsFailed: list.isError,
		runs: [...(openRuns.data ?? []), ...(resolvedRuns.data ?? [])],
		runMarks: new Map(list.data?.runs.map((mark) => [mark.chatId, mark])),
		runsPending: openRuns.isPending || resolvedRuns.isPending,
		automationFailing,
	};
}

/** What `useOwnerWork` reads for a bot or a project. */
type OwnerWorkList = {
	chats: readonly ListedChat[];
	/** Whether the chats have yet to load; `chats` is empty until they have. */
	chatsPending: boolean;
	chatsFailed: boolean;
	/** Its open runs, the latest to move first, then its latest resolved ones. */
	runs: ListedRun[];
	/** How the runs members wrote in stand for the viewer, by the run's chat; see `ProjectChatList.runs`. */
	runMarks: ReadonlyMap<string, RunMark>;
	runsPending: boolean;
	automationFailing: boolean;
};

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
	const isChat = "chat" in item;
	const chatId = isChat ? item.chat.id : item.chatId;
	const title = isChat ? item.chat.title : item.automationName;
	const resolved = (isChat ? item.chat.resolvedAt : item.resolvedAt) !== null;
	const unread = !resolved && (isChat ? item.unreadMessages : (mark?.unreadMessages ?? 0)) > 0;
	const setResolved = useSetResolved(chatId, isChat ? undefined : resourceProjectId(owner));
	const action = resolved ? "Reopen" : "Resolve";
	const mayResolve = resourcePermissions(owner).resolveChats;
	const showActionOnTouch = mayResolve && !canHover;
	const participants = isChat ? participantsShown(item, owner) : [];
	const talking = namesOf(participants, memberId);
	const at = new Date(movedAt(item));
	const lastActivity = at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
	const details = (
		<Stack gap={1} className="min-w-0 wrap-anywhere">
			{title}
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
			weight={unread ? "semibold" : selected ? "medium" : undefined}
			className="min-w-0 flex-1 truncate"
		>
			{title}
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
					{formatElapsedMinutes(now - at.getTime())}
				</span>
			</time>
		</Text>
	);

	return (
		<ChatContextMenu
			chatId={chatId}
			owner={owner}
			name={isChat ? title : undefined}
			unread={unread}
			resolved={resolved}
			setResolved={setResolved}
		>
			<SidebarMenuItem className="@container/entry grid auto-cols-max grid-cols-1 items-center gap-x-2">
				{/* The link spans the row. Its last column lets the action replace the time. */}
				<Tooltip>
					<Item
						render={
							<TooltipTrigger render={<OwnerLink owner={owner} to={{ page: "chat", chatId }} />} />
						}
						size="xs"
						variant={selected ? "outline" : "default"}
						className="col-span-2 col-start-1 row-start-1 grid min-w-0 grid-cols-subgrid gap-y-1"
						aria-current={selected ? "page" : undefined}
						onDoubleClick={hideSidebar}
					>
						{resolved ? (
							<Row gap={2} className="@container min-w-0">
								<span className="flex @max-[11rem]/entry:hidden">
									{!isChat ? (
										<Zap />
									) : participants.length ? (
										<ParticipantFaces
											participants={participants}
											shown={1}
											size={16}
											surface="var(--sidebar)"
										/>
									) : (
										<MessageCircle />
									)}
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
								className="@container col-span-2 col-start-1 row-start-2 min-h-6 min-w-0"
							>
								{showActionOnTouch && time}
								{isChat ? (
									<ChatDetails row={item} participants={participants} talking={talking} />
								) : (
									<RunDetails run={item} mark={mark} />
								)}
							</Row>
						)}
					</Item>
					<TooltipContent side="right" align="start">
						{details}
					</TooltipContent>
				</Tooltip>
				{mayResolve && (
					<span
						className={cn(
							"col-start-2 row-start-1 z-10 flex justify-end justify-self-end",
							!resolved && "self-start",
							// The negative margin on sr-only would push the hidden action past the list's edge.
							canHover &&
								"sr-only m-0 group-focus-within/menu-item:not-sr-only group-hover/menu-item:not-sr-only",
						)}
					>
						<IconButton
							label={action}
							aria-label={`${action}: ${title}`}
							side="top"
							size={canHover ? "icon-sm" : "icon"}
							className={cn("me-1", !resolved && (canHover ? "mt-1" : "mt-0.5"))}
							disabled={setResolved.isPending}
							onClick={() => setResolved.mutate(!resolved)}
						>
							{resolved ? <RotateCcw aria-hidden /> : <Check aria-hidden />}
						</IconButton>
					</span>
				)}
			</SidebarMenuItem>
		</ChatContextMenu>
	);
}

/** Keep the status in view when there is only room for one detail under the title. */
function ChatDetails({
	row,
	participants,
	talking,
}: {
	row: ListedChat;
	participants: readonly Participant[];
	talking: string;
}) {
	const needsYou = needsViewer(row);
	const status = row.status;
	return (
		<>
			<span className="sr-only">{talking || "No one yet"}</span>
			{participants.length > 0 && (
				<span className={status || needsYou ? "hidden @3xs:flex" : "flex @max-[10rem]:hidden"}>
					<ParticipantFaces
						participants={participants}
						shown={4}
						size={16}
						surface="var(--sidebar)"
					/>
				</span>
			)}
			<span className={status || needsYou ? "flex @max-[13rem]:sr-only" : "flex"}>
				<MessageCount count={row.messageCount} />
			</span>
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
		<Text tone="warning" size="xs" className="inline-flex min-w-0 items-center gap-1">
			<Hand aria-hidden />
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
