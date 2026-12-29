import {
	AtSign,
	Bell,
	BellOff,
	BellRing,
	Clock,
	Ellipsis,
	type IconComponent,
	Settings,
} from "@nitric/suga-icons";
import type { NotificationLevel, NotificationSettings } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { settingsSectionLink } from "@/lib/links.ts";
import { NOTIFICATION_LEVEL_LABELS, NOTIFICATION_LEVELS } from "@/lib/notification-choices.ts";
import {
	formatUntil,
	levelAbove,
	levelChosenFor,
	MUTE_DURATIONS,
	mutedUntilFor,
	type NotificationPlace,
	useMuteNotifications,
	useSetNotificationLevel,
} from "@/lib/notifications.ts";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuTrigger,
} from "@/ui/primitives/context-menu.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { RowMenuTrigger, RowTitle } from "@/ui/primitives/list-row.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * Right-clicking `children`, a project's or a bot's row in the sidebar, offers
 * what it notifies the member about, muting it among them, and, under More
 * options, muting it for a while. Until
 * `settings` load, right-clicking does nothing; `children` stays the same
 * element either way, so the row isn't remounted when they arrive.
 */
export function NotificationsContextMenu({
	settings,
	place,
	children,
}: {
	settings: NotificationSettings | undefined;
	place: NotificationPlace;
	children: ReactElement;
}) {
	return (
		<ContextMenu disabled={!settings}>
			<ContextMenuTrigger render={children} />
			{settings && (
				<ContextMenuContent className="min-w-60">
					<LevelChoices settings={settings} place={place} label="Notify you about…" />
					<DropdownMenuSeparator />
					<MoreOptions settings={settings} place={place} />
				</ContextMenuContent>
			)}
		</ContextMenu>
	);
}

/**
 * More options: muting the place for one of its durations or, while
 * it is muted for a while, unmuting it, then the way to every notification
 * setting. A place that notifies of nothing anyway has no durations to offer.
 */
function MoreOptions({
	settings,
	place,
}: {
	settings: NotificationSettings;
	place: NotificationPlace;
}) {
	const mute = useMuteNotifications();
	const mutedUntil = mutedUntilFor(settings, place);
	const notifiesOfNothing = (levelChosenFor(settings, place) ?? levelAbove(settings)) === "nothing";
	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>
				<Ellipsis />
				More options
			</DropdownMenuSubTrigger>
			<DropdownMenuContent side="right" align="start" className="min-w-52">
				{mutedUntil ? (
					<DropdownMenuItem onClick={() => mute.mutate({ place, until: null })}>
						<Bell />
						<span className="flex flex-col">
							Unmute
							<Text size="xs" tone="muted">
								Muted until {formatUntil(mutedUntil)}
							</Text>
						</span>
					</DropdownMenuItem>
				) : (
					!notifiesOfNothing &&
					MUTE_DURATIONS.map((duration) => (
						<DropdownMenuItem
							key={duration.label}
							onClick={() => mute.mutate({ place, until: duration.until(new Date()) })}
						>
							<Clock />
							Mute {duration.label.toLowerCase()}
						</DropdownMenuItem>
					))
				)}
				{(mutedUntil || !notifiesOfNothing) && <DropdownMenuSeparator />}
				<DropdownMenuItem render={<Link {...settingsSectionLink("notifications")} />}>
					<Settings />
					Notification settings
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenuSub>
	);
}

/** A bell struck through, after the name of a project or bot the member muted, for good or for a while. */
export function MutedMark({
	settings,
	place,
}: {
	settings: NotificationSettings | undefined;
	place: NotificationPlace;
}) {
	if (!settings) return null;
	const mutedUntil = mutedUntilFor(settings, place);
	if (!mutedUntil && levelChosenFor(settings, place) !== "nothing") return null;
	return (
		<BellOff
			aria-hidden={false}
			role="img"
			aria-label={mutedUntil ? `Muted until ${formatUntil(mutedUntil)}` : "Muted"}
			className="shrink-0 text-muted-foreground"
		/>
	);
}

/** A settings row that shows the level chosen for a place and opens the menu that changes it. */
export function NotificationLevelRow({
	settings,
	place,
	name,
}: {
	settings: NotificationSettings;
	place: NotificationPlace;
	name: string;
}) {
	const chosen = levelChosenFor(settings, place);
	const value = chosen ? NOTIFICATION_LEVEL_LABELS[chosen] : "Default";
	return (
		<DropdownMenu>
			<RowMenuTrigger label={`Notifications for ${name}, ${value}`}>
				<span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3.5 gap-y-0.5">
					<RowTitle className="wrap-anywhere">{name}</RowTitle>
					<Text size="sm" tone="muted">
						{value}
					</Text>
				</span>
			</RowMenuTrigger>
			<DropdownMenuContent align="end" className="w-auto min-w-56">
				<LevelChoices settings={settings} place={place} />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** The choice that follows the level above, as against choosing one for this place. */
const FOLLOW = "follow";

const LEVEL_ICONS: Record<NotificationLevel, IconComponent> = {
	all: BellRing,
	mentions: AtSign,
	nothing: BellOff,
};

/** The levels a place can take, the one it follows from above first, under `label` when given. */
function LevelChoices({
	settings,
	place,
	label,
}: {
	settings: NotificationSettings;
	place: NotificationPlace;
	label?: string;
}) {
	const setLevel = useSetNotificationLevel();
	const followed = levelAbove(settings);
	const FollowedIcon = LEVEL_ICONS[followed];
	return (
		<DropdownMenuRadioGroup value={levelChosenFor(settings, place) ?? FOLLOW}>
			{label && <DropdownMenuLabel>{label}</DropdownMenuLabel>}
			<DropdownMenuRadioItem
				value={FOLLOW}
				closeOnClick
				onClick={() => setLevel.mutate({ place, level: null })}
			>
				<FollowedIcon className="text-muted-foreground" />
				Default ({NOTIFICATION_LEVEL_LABELS[followed].toLowerCase()})
			</DropdownMenuRadioItem>
			{NOTIFICATION_LEVELS.map((level) => {
				const Icon = LEVEL_ICONS[level];
				return (
					<DropdownMenuRadioItem
						key={level}
						value={level}
						closeOnClick
						onClick={() => setLevel.mutate({ place, level })}
					>
						<Icon />
						{NOTIFICATION_LEVEL_LABELS[level]}
					</DropdownMenuRadioItem>
				);
			})}
		</DropdownMenuRadioGroup>
	);
}
