import type {
	AutomationRunNotifications,
	NotificationSettings,
	QuietHours,
} from "@sugabots/contracts";
import { useId } from "react";
import { failureMessage } from "@/lib/failure.ts";
import {
	DEFAULT_QUIET_HOURS,
	NOTIFICATION_LEVEL_LABELS,
	NOTIFICATION_LEVEL_NOTES,
	NOTIFICATION_LEVELS,
} from "@/lib/notification-choices.ts";
import {
	formatUntil,
	MUTE_DURATIONS,
	useBrowserNotifications,
	useChangeNotificationPreferences,
	useNotificationSettings,
} from "@/lib/notifications.ts";
import { useProjects } from "@/lib/projects.ts";
import {
	SettingsChoiceRow,
	SettingsControlRow,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/primitives/dropdown-menu.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { NotificationLevelPicker } from "./NotificationLevelMenu.tsx";

/** What Sugabots notifies the member about, where, and when not. */
export function NotificationsSettings({ headingLevel }: { headingLevel: 2 | 3 }) {
	const { data: settings, error } = useNotificationSettings();
	return (
		<SettingsPage description="What Sugabots tells you about, and when.">
			<ThisBrowser headingLevel={headingLevel} />
			{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			{settings && (
				<>
					<NotifyAbout headingLevel={headingLevel} settings={settings} />
					<AlsoNotifyAbout headingLevel={headingLevel} settings={settings} />
					<Pause settings={settings} />
					<QuietHoursSettings headingLevel={headingLevel} settings={settings} />
					<ProjectLevels headingLevel={headingLevel} settings={settings} />
				</>
			)}
		</SettingsPage>
	);
}

/** Turning notifications on or off in this browser, and why it can't be when it can't. */
function ThisBrowser({ headingLevel }: { headingLevel: 2 | 3 }) {
	const { status, enable, disable, sendTest } = useBrowserNotifications();
	const failure = enable.error ?? disable.error ?? sendTest.error;
	const on = status.state === "on";

	return (
		<SettingsGroup
			headingLevel={headingLevel}
			label="This browser"
			note={
				failure
					? failureMessage(failure)
					: status.state === "unsupported"
						? "This browser can't show notifications. On an iPhone or iPad, add Sugabots to your Home Screen and open it from there."
						: status.state === "denied"
							? "Notifications are blocked for Sugabots. Allow them in your browser's settings for this site, then come back."
							: undefined
			}
		>
			<SettingsRow
				label="Notifications"
				sub="Each browser and device is turned on by itself, and notifies you while Sugabots is open in it."
				trailing={
					on || status.state === "off" ? (
						<Switch
							aria-label="Notifications in this browser"
							checked={on}
							disabled={enable.isPending || disable.isPending}
							onCheckedChange={(on) => (on ? enable.mutate() : disable.mutate())}
						/>
					) : (
						<RowValue>{status.state === "denied" ? "Blocked" : "Not available"}</RowValue>
					)
				}
			/>
			{on && (
				<SettingsRow
					label="Send a test notification"
					trailing={
						<Button
							size="sm"
							variant="secondary"
							disabled={sendTest.isPending}
							onClick={() => sendTest.mutate()}
						>
							{sendTest.isSuccess ? "Sent" : "Send"}
						</Button>
					}
				/>
			)}
		</SettingsGroup>
	);
}

const LEVEL_OPTIONS = NOTIFICATION_LEVELS.map((value) => ({
	value,
	label: NOTIFICATION_LEVEL_LABELS[value],
}));

function NotifyAbout({
	headingLevel,
	settings,
}: {
	headingLevel: 2 | 3;
	settings: NotificationSettings;
}) {
	const change = useChangeNotificationPreferences();
	return (
		<SettingsGroup
			headingLevel={headingLevel}
			label="Notify me about"
			note={NOTIFICATION_LEVEL_NOTES[settings.level]}
		>
			<SettingsChoiceRow
				label="Notify me about"
				options={LEVEL_OPTIONS}
				value={settings.level}
				onChange={(level) => change({ level })}
			/>
		</SettingsGroup>
	);
}

function Pause({ settings }: { settings: NotificationSettings }) {
	const change = useChangeNotificationPreferences();
	const pausedUntil = settings.pausedUntil ? new Date(settings.pausedUntil) : null;
	const paused = pausedUntil !== null && pausedUntil > new Date();
	const pauseUntil = (until: Date | null) => change({ pausedUntil: until?.toISOString() ?? null });

	return (
		<SettingsGroup>
			<SettingsRow
				label="Pause notifications"
				sub={paused ? `Paused until ${formatUntil(pausedUntil)}` : undefined}
				trailing={
					paused ? (
						<Button size="sm" variant="secondary" onClick={() => pauseUntil(null)}>
							Resume
						</Button>
					) : (
						<DropdownMenu>
							<DropdownMenuTrigger render={<Button size="sm" variant="secondary" />}>
								Pause
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="min-w-44">
								{MUTE_DURATIONS.map((pause) => (
									<DropdownMenuItem
										key={pause.label}
										onClick={() => pauseUntil(pause.until(new Date()))}
									>
										{pause.label}
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					)
				}
			/>
		</SettingsGroup>
	);
}

const AUTOMATION_RUN_OPTIONS: { value: AutomationRunNotifications; label: string }[] = [
	{ value: "failures", label: "Failed" },
	{ value: "all", label: "Every run" },
	{ value: "none", label: "None" },
];

/** What besides messages the member hears of, unless their level is Nothing. */
function AlsoNotifyAbout({
	headingLevel,
	settings,
}: {
	headingLevel: 2 | 3;
	settings: NotificationSettings;
}) {
	const change = useChangeNotificationPreferences();
	return (
		<SettingsGroup
			headingLevel={headingLevel}
			label="Also notify me when"
			note="Runs of automations you made or started. Muting a project or bot quiets these too."
		>
			<SettingsRow
				label="A bot can't finish its reply to me"
				trailing={
					<Switch
						aria-label="A bot can't finish its reply to me"
						checked={settings.turnFailures}
						onCheckedChange={(turnFailures) => change({ turnFailures })}
					/>
				}
			/>
			<SettingsChoiceRow
				label="My automations run"
				options={AUTOMATION_RUN_OPTIONS}
				value={settings.automationRuns}
				onChange={(automationRuns) => change({ automationRuns })}
			/>
		</SettingsGroup>
	);
}

function QuietHoursSettings({
	headingLevel,
	settings,
}: {
	headingLevel: 2 | 3;
	settings: NotificationSettings;
}) {
	const change = useChangeNotificationPreferences();
	const fromId = useId();
	const toId = useId();
	const quietHours = settings.quietHours;
	const save = (next: QuietHours | null) => change({ quietHours: next });
	const thisDevicesTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

	return (
		<SettingsGroup
			headingLevel={headingLevel}
			label="Quiet hours"
			note={
				quietHours
					? `No notifications between these times each day, in ${quietHours.timeZone}.`
					: "Turn off notifications overnight, or whenever you're not working."
			}
		>
			<SettingsRow
				label="Quiet hours"
				trailing={
					<Switch
						aria-label="Quiet hours"
						checked={quietHours !== null}
						onCheckedChange={(on) =>
							save(on ? { ...DEFAULT_QUIET_HOURS, timeZone: thisDevicesTimeZone } : null)
						}
					/>
				}
			/>
			{quietHours && (
				<>
					<SettingsControlRow label="From" htmlFor={fromId}>
						<TimeInput
							id={fromId}
							value={quietHours.from}
							onChange={(from) => save({ ...quietHours, from, timeZone: thisDevicesTimeZone })}
						/>
					</SettingsControlRow>
					<SettingsControlRow label="To" htmlFor={toId}>
						<TimeInput
							id={toId}
							value={quietHours.to}
							onChange={(to) => save({ ...quietHours, to, timeZone: thisDevicesTimeZone })}
						/>
					</SettingsControlRow>
				</>
			)}
		</SettingsGroup>
	);
}

function TimeInput({
	id,
	value,
	onChange,
}: {
	id: string;
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<Input
			id={id}
			type="time"
			value={value}
			// A time being typed is empty until it is whole.
			onChange={(event) => event.target.value && onChange(event.target.value)}
			className="ml-auto w-auto"
		/>
	);
}

/** A level for each project, in place of the member's own. */
function ProjectLevels({
	headingLevel,
	settings,
}: {
	headingLevel: 2 | 3;
	settings: NotificationSettings;
}) {
	const { data: projects } = useProjects();
	if (!projects || projects.length === 0) return null;
	return (
		<SettingsGroup
			headingLevel={headingLevel}
			label="Projects"
			note="A project or bot set to Default follows what you chose above. Right-click a project or a bot in the sidebar to change it there."
		>
			{projects.map((project) => (
				<SettingsRow
					key={project.id}
					label={project.name}
					trailing={
						<NotificationLevelPicker
							settings={settings}
							place={{ kind: "project", id: project.id }}
							name={project.name}
						/>
					}
				/>
			))}
		</SettingsGroup>
	);
}
