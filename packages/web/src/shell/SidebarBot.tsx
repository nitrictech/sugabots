import type { LivelyFace } from "@sugabots/avatars";
import type { AttentionMark, Bot, NotificationSettings } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useRef } from "react";
import { botLink } from "@/lib/links.ts";
import { formatCount } from "@/lib/name-list.ts";
import { problemsLabel, useOwnerProblems } from "@/lib/owner-pages.ts";
import { useHideSidebar } from "@/lib/sidebar-open.tsx";
import { MutedMark, NotificationsContextMenu } from "@/screens/NotificationLevelMenu.tsx";
import { type Attention, AttentionDot, ProblemMark } from "@/shell/attention-dot.tsx";
import { TurnTakingAvatar } from "@/shell/Bot.tsx";
import { OWNER_MARK_SIZE_PX, OwnerMark, visibilityLabel } from "@/shell/OwnerMark.tsx";
import {
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "@/ui/primitives/sidebar.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** How a bot stands for the viewer, as the sidebar marks it: its default project's attention mark. */
export type BotStanding = AttentionMark & { bot: Bot };

/**
 * A bot on one line, which opens its page: its chats on a phone, and
 * starting a chat with it on a wider screen. At its end, what is new in it,
 * and beside that an alert while something is wrong that its settings or
 * automations set right. Right-clicked, it offers its notifications.
 * A group heading gives the bot's visibility in the sidebar. On a phone
 * the bots share one list, so the row shows the visibility beside the name.
 */
export function SidebarBot({
	standing,
	selected,
	notificationSettings,
	sub = false,
	size,
}: {
	standing: BotStanding;
	/** Listed under one of the Bots group's visibilities, rather than on its own. */
	sub?: boolean;
	/** shadcn's row size, for a top-level row; `lg` is tall enough for a thumb. */
	size?: "default" | "lg";
	/** Whether the bot's page is the one open. */
	selected: boolean;
	notificationSettings?: NotificationSettings;
}) {
	const { bot, unreadMessages, needsApproval, failedAutomations } = standing;
	const face = useRef<LivelyFace>(null);
	const hideSidebar = useHideSidebar();
	const problem = problemsLabel(useOwnerProblems({ bot }, failedAutomations > 0));
	const attention = hasNews(standing);
	const visibility = visibilityLabel({ bot });
	const notificationPlace = { kind: "bot", id: bot.id } as const;
	const link = (
		<Link
			{...botLink(bot)}
			aria-current={selected ? "page" : undefined}
			onDoubleClick={hideSidebar}
			onPointerEnter={() => face.current?.hop()}
		/>
	);
	const content = (
		<>
			<OwnerMark ownerId={bot.id}>
				<TurnTakingAvatar bot={bot} size={OWNER_MARK_SIZE_PX} faceRef={face} />
			</OwnerMark>
			<RowName bold={attention}>{bot.name}</RowName>
			{visibility && (
				<Text size="xs" tone="muted" className={sub ? "sr-only" : "shrink-0"}>
					{visibility}
				</Text>
			)}
			<MutedMark settings={notificationSettings} place={notificationPlace} />
			<RowEnd unreadMessages={unreadMessages} needsApproval={needsApproval} problem={problem} />
		</>
	);
	if (sub) {
		return (
			<SidebarMenuSubItem>
				<NotificationsContextMenu settings={notificationSettings} place={notificationPlace}>
					<SidebarMenuSubButton isActive={selected} render={link}>
						{content}
					</SidebarMenuSubButton>
				</NotificationsContextMenu>
			</SidebarMenuSubItem>
		);
	}
	return (
		<SidebarMenuItem>
			<NotificationsContextMenu settings={notificationSettings} place={notificationPlace}>
				<SidebarMenuButton isActive={selected} size={size} render={link}>
					{content}
				</SidebarMenuButton>
			</NotificationsContextMenu>
		</SidebarMenuItem>
	);
}

/**
 * A sidebar row's name: bold while something in it is new, and cut short with
 * an ellipsis, as the stock row only cuts its last part short and marks follow the name.
 */
export function RowName({ bold, children }: { bold: boolean; children: ReactNode }) {
	return (
		<Text weight={bold ? "semibold" : undefined} className="min-w-0 truncate">
			{children}
		</Text>
	);
}

/**
 * The end of a bot's or project's row, read after its name: a dot while
 * something waits on the viewer, and an alert while something is wrong that
 * its settings or automations set right. Never squeezed by a long name.
 */
export function RowEnd({ problem, ...waiting }: Waiting & { problem: string | undefined }) {
	if (!hasNews(waiting) && !problem) return null;
	return (
		<span className="ml-auto flex shrink-0 items-center gap-1.5">
			<span className="sr-only">, </span>
			<RowAttention {...waiting} />
			{problem && <ProblemMark label={problem} />}
		</span>
	);
}

/** What waits on the viewer in a bot or project. */
type Waiting = Pick<AttentionMark, "unreadMessages" | "needsApproval">;

/** Whether a bot or project holds something the viewer has not seen: unread messages, or a decision. */
export function hasNews({ unreadMessages, needsApproval }: Waiting): boolean {
	return needsApproval || unreadMessages > 0;
}

/**
 * What a bot's or project's dot says, if anything: it needs the viewer, as a
 * decision or a mention does, or it holds unread messages, with how many.
 */
export function describeAttention({
	unreadMessages,
	needsApproval,
}: Waiting): { attention: Attention; label: string } | undefined {
	const unread =
		unreadMessages > 0
			? formatCount(unreadMessages, "unread message", "unread messages")
			: undefined;
	if (needsApproval) {
		return { attention: "needsYou", label: unread ? `${unread}, needs you` : "Needs you" };
	}
	return unread ? { attention: "unread", label: unread } : undefined;
}

/**
 * At a row's end: a dot while it waits on the viewer. Unread messages show in
 * the row's bold name, so they are only counted for a screen reader.
 */
export function RowAttention({ className, ...waiting }: Waiting & { className?: string }) {
	const mark = describeAttention(waiting);
	if (!mark) return null;
	if (mark.attention === "unread") return <span className="sr-only">{mark.label}</span>;
	return <AttentionDot attention="needsYou" label={mark.label} className={className} />;
}
