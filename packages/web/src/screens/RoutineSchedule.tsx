import { Minus, Plus, X } from "@nitric/suga-icons";
import {
	type CalendarSchedule,
	MAX_EVERY_DAYS,
	MAX_EVERY_MONTHS,
	MAX_EVERY_WEEKS,
} from "@sugabots/contracts";
import { formatEvery, formatTime } from "@sugabots/contracts/routine-schedule-label";
import {
	canAddTime,
	DAY_OPTIONS,
	formatDayOfMonth,
	nextTime,
	REPEAT_OPTIONS,
	type RoutineReading,
	TIME_STEP_MINUTES,
	withRepeat,
} from "@/lib/routine-schedule.ts";
import { dateIn } from "@/lib/time-zones.ts";
import {
	SettingsChoiceRow,
	SettingsControlRow,
	SettingsGroup,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { ButtonGroup } from "@/ui/primitives/button-group.tsx";
import { FieldLegend, FieldSet } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** The most of each unit a routine can skip between runs. */
const MAX_EVERY = { daily: MAX_EVERY_DAYS, weekly: MAX_EVERY_WEEKS, monthly: MAX_EVERY_MONTHS };

/** The days of the month a routine can pick: the 1st to the 28th, so each falls in every month, then the last day. */
const LAST_NUMBERED_DAY = 28;

/**
 * A routine's groups: how often it repeats and every how many, on which days,
 * then at which times, with `note` under the last. A routine stored as cron
 * shows as written until a repeat is picked in its place.
 */
export function RoutineGroups({
	reading,
	timeZone,
	onChooseTimeZone,
	note,
	onChange,
}: {
	reading: RoutineReading;
	timeZone: string;
	onChooseTimeZone: () => void;
	note: string | undefined;
	onChange: (schedule: CalendarSchedule) => void;
}) {
	const schedule = reading.kind === "picked" ? reading.schedule : undefined;
	return (
		<>
			<SettingsGroup>
				<SettingsChoiceRow
					label="Repeat"
					options={REPEAT_OPTIONS}
					value={schedule?.repeat}
					onChange={(repeat) => onChange(withRepeat(reading, repeat, timeZone))}
				/>
				{reading.kind === "written" && (
					<SettingsRow
						label={reading.label}
						sub={
							<>
								<code className="block wrap-anywhere">{reading.expression}</code>
								Pick a repeat to replace it.
							</>
						}
					/>
				)}
				{schedule && <RepeatRows timeZone={timeZone} schedule={schedule} onChange={onChange} />}
			</SettingsGroup>
			<SettingsGroup note={note}>
				{schedule && (
					<TimesRow times={schedule.times} onChange={(times) => onChange({ ...schedule, times })} />
				)}
				<SettingsRow label="Time zone" sub={timeZone} chevron onClick={onChooseTimeZone} />
			</SettingsGroup>
		</>
	);
}

/** Every how many days, weeks or months, and for a weekly or monthly routine, on which days. */
function RepeatRows({
	schedule,
	timeZone,
	onChange,
}: {
	schedule: CalendarSchedule;
	timeZone: string;
	onChange: (schedule: CalendarSchedule) => void;
}) {
	// How often counts from today, so a change of pace starts now.
	const changeEvery = (every: number) =>
		onChange({ ...schedule, every, startsOn: dateIn(new Date(), timeZone) });
	const max = MAX_EVERY[schedule.repeat];

	return (
		<>
			<StepperRow
				label="Every"
				value={formatEvery(schedule)}
				lessLabel="Closer together"
				moreLabel="Further apart"
				onLess={schedule.every > 1 ? () => changeEvery(schedule.every - 1) : undefined}
				onMore={schedule.every < max ? () => changeEvery(schedule.every + 1) : undefined}
			/>
			{schedule.repeat === "weekly" && (
				<SettingsControlRow label="Days" stackOnPhone>
					<FieldSet className="grid min-w-0 flex-1 grid-cols-7 gap-1">
						<FieldLegend className="sr-only">Days</FieldLegend>
						{DAY_OPTIONS.map((day) => {
							const selected = schedule.days.includes(day.value);
							return (
								<Button
									key={day.value}
									type="button"
									variant={selected ? "default" : "outline"}
									size="lg"
									className="min-w-0"
									aria-label={day.long}
									aria-pressed={selected}
									onClick={() =>
										onChange({
											...schedule,
											days: selected
												? schedule.days.filter((value) => value !== day.value)
												: [...schedule.days, day.value],
										})
									}
								>
									{day.long.slice(0, 2)}
								</Button>
							);
						})}
					</FieldSet>
				</SettingsControlRow>
			)}
			{schedule.repeat === "monthly" && (
				<StepperRow
					label="On the"
					value={formatDayOfMonth(schedule.dayOfMonth)}
					lessLabel="A day earlier"
					moreLabel="A day later"
					onLess={() =>
						onChange({ ...schedule, dayOfMonth: stepDayOfMonth(schedule.dayOfMonth, -1) })
					}
					onMore={() =>
						onChange({ ...schedule, dayOfMonth: stepDayOfMonth(schedule.dayOfMonth, 1) })
					}
				/>
			)}
		</>
	);
}

/** The times a day can be picked from: each half hour. */
const PICKABLE_TIMES = Array.from(
	{ length: (24 * 60) / TIME_STEP_MINUTES },
	(_, index) => index * TIME_STEP_MINUTES,
);

/**
 * The times a routine runs at, each a chip picked from the half hours, with
 * an × to remove it while another is left, and + Add for one more.
 */
function TimesRow({
	times,
	onChange,
}: {
	times: readonly number[];
	onChange: (times: number[]) => void;
}) {
	return (
		<SettingsControlRow label="Times" stackOnPhone>
			<ul className="flex flex-1 flex-wrap gap-2">
				{times.map((time, index) => {
					const label = `Time ${index + 1}`;
					const others = times.filter((_, other) => other !== index);
					// A time read from cron can sit between the half hours; it stays pickable as it is.
					const options = PICKABLE_TIMES.includes(time)
						? PICKABLE_TIMES
						: [...PICKABLE_TIMES, time].sort((a, b) => a - b);
					return (
						<li
							// biome-ignore lint/suspicious/noArrayIndexKey: a time is its place in the list, so it keeps its chip, and its focus, as it changes to another time.
							key={index}
						>
							<ButtonGroup aria-label={label}>
								<TimeSelect
									label={label}
									value={time}
									options={options}
									taken={others}
									onChange={(picked) =>
										onChange(times.map((current, other) => (other === index ? picked : current)))
									}
								/>
								{times.length > 1 && (
									<IconButton
										variant="outline"
										size="icon"
										shape="square"
										label={`Remove ${formatTime(time)}`}
										onClick={() => onChange(others)}
									>
										<X />
									</IconButton>
								)}
							</ButtonGroup>
						</li>
					);
				})}
				{canAddTime(times) && (
					<li>
						<Button
							variant="outline"
							aria-label="Add a time"
							onClick={() => onChange([...times, nextTime(times)])}
						>
							<Plus aria-hidden data-icon="inline-start" />
							Add
						</Button>
					</li>
				)}
			</ul>
		</SettingsControlRow>
	);
}

/**
 * A time chip's picker. Its list opens below the chip and scrolls within a
 * few rows' height, rather than filling the screen with every half hour as
 * the system's own select does.
 */
function TimeSelect({
	label,
	value,
	options,
	taken,
	onChange,
}: {
	label: string;
	value: number;
	options: readonly number[];
	/** Times the routine's other chips hold, shown but not pickable. */
	taken: readonly number[];
	onChange: (time: number) => void;
}) {
	return (
		<Select
			value={value}
			itemToStringLabel={formatTime}
			onValueChange={(picked) => {
				if (picked !== null) onChange(picked);
			}}
		>
			<SelectTrigger aria-label={label}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent alignItemWithTrigger={false} align="start" className="max-h-popover">
				<SelectGroup>
					{options.map((option) => (
						<SelectItem key={option} value={option} disabled={taken.includes(option)}>
							{formatTime(option)}
						</SelectItem>
					))}
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}

/** The 1st to the 28th, then the last day, round again either way. */
function stepDayOfMonth(day: number | "last", step: 1 | -1): number | "last" {
	const position = day === "last" ? LAST_NUMBERED_DAY + 1 : day;
	const next = ((position - 1 + step + LAST_NUMBERED_DAY + 1) % (LAST_NUMBERED_DAY + 1)) + 1;
	return next === LAST_NUMBERED_DAY + 1 ? "last" : next;
}

/** A row with a value between − and +. */
function StepperRow({
	label,
	value,
	lessLabel,
	moreLabel,
	onLess,
	onMore,
}: {
	label: string;
	value: string;
	lessLabel: string;
	moreLabel: string;
	/** Absent when the value is as low as it goes. */
	onLess: (() => void) | undefined;
	/** Absent when the value is as high as it goes. */
	onMore: (() => void) | undefined;
}) {
	return (
		<SettingsControlRow label={label}>
			<Row className="min-w-0 flex-1" justify="end" gap={2}>
				<IconButton label={lessLabel} onClick={onLess} disabled={!onLess}>
					<Minus />
				</IconButton>
				<output aria-label={label} className="min-w-16">
					<Text className="block" align="center" weight="semibold" tabularNumbers>
						{value}
					</Text>
				</output>
				<IconButton label={moreLabel} onClick={onMore} disabled={!onMore}>
					<Plus />
				</IconButton>
			</Row>
		</SettingsControlRow>
	);
}
