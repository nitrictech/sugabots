import type { Weekday } from "@sugabots/contracts";
import { calendarScheduleLabel } from "@sugabots/contracts/routine-schedule-label";
import { cn } from "cn";
import { MinusIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { cast } from "@/cast";
import { BotAvatar } from "@/components/bot-avatar";
import { DemoCard } from "@/components/demo-card";
import { Button } from "@/components/ui/button";
import { ChoiceChips } from "@/components/ui/choice-chips";

const repeats = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" } as const;
type Repeat = keyof typeof repeats;

const days = [
	["M", "Mondays", "mon"],
	["Tu", "Tuesdays", "tue"],
	["W", "Wednesdays", "wed"],
	["Th", "Thursdays", "thu"],
	["F", "Fridays", "fri"],
	["Sa", "Saturdays", "sat"],
	["Su", "Sundays", "sun"],
] as const satisfies readonly (readonly [string, string, Weekday])[];

/** Monday to Friday, which the app sums up as "Weekdays". */
const WORKING_DAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri"];
/** Any date will do: the demo's routines repeat every day, week or month from it. */
const STARTS_ON = "2026-01-05";
/** The day of the month a monthly routine runs on. The app's summary doesn't name it, so the demo has no picker for it. */
const DAY_OF_MONTH = 1;

const HOURS_IN_DAY = 24;

const ROW_LABEL = "w-16 text-sm font-semibold";

/** How the app words a routine, e.g. "Weekdays at 8:00". */
function describeRoutine(repeat: Repeat, pickedDays: readonly Weekday[], hour: number) {
	const times = [hour * 60];
	if (repeat === "daily") {
		return calendarScheduleLabel({ repeat: "daily", every: 1, times, startsOn: STARTS_ON });
	}
	if (repeat === "monthly") {
		return calendarScheduleLabel({
			repeat: "monthly",
			every: 1,
			dayOfMonth: DAY_OF_MONTH,
			times,
			startsOn: STARTS_ON,
		});
	}
	if (pickedDays.length === 0) return "Pick at least one day";
	return calendarScheduleLabel({
		repeat: "weekly",
		every: 1,
		days: pickedDays,
		times,
		startsOn: STARTS_ON,
	});
}

/** A routine's settings to play with, and the summary the app shows for them. */
export function RoutineBuilder() {
	const [repeat, setRepeat] = useState<Repeat>("weekly");
	const [pickedDays, setPickedDays] = useState<readonly Weekday[]>(WORKING_DAYS);
	const [hour, setHour] = useState(8);
	const bot = cast.inboxSorter;

	/** Picks or unpicks a day, keeping the picked ones in the week's order. */
	function toggleDay(day: Weekday) {
		setPickedDays((current) => {
			const picked = current.includes(day) ? current.filter((d) => d !== day) : [...current, day];
			return days.map(([, , weekday]) => weekday).filter((weekday) => picked.includes(weekday));
		});
	}

	return (
		<DemoCard>
			<div className="flex flex-col gap-4 border-b px-5 py-4">
				<ChoiceChips
					label="Repeat"
					labelClassName={cn("float-left", ROW_LABEL)}
					options={repeats}
					value={repeat}
					onChange={setRepeat}
				/>
				{repeat === "weekly" && (
					<div className="flex flex-wrap items-center gap-1.5">
						<span className={ROW_LABEL}>Days</span>
						{days.map(([short, long, weekday]) => (
							<button
								key={long}
								type="button"
								aria-label={long}
								aria-pressed={pickedDays.includes(weekday)}
								onClick={() => toggleDay(weekday)}
								className={cn(
									"size-8 rounded-full text-xs font-semibold transition-colors",
									pickedDays.includes(weekday)
										? "bg-brand text-brand-foreground"
										: "bg-muted text-muted-foreground",
								)}
							>
								{short}
							</button>
						))}
					</div>
				)}
				<div className="flex items-center gap-2">
					<span className={ROW_LABEL}>Times</span>
					<Button
						variant="outline"
						size="icon-sm"
						aria-label="Earlier"
						onClick={() => setHour((h) => (h + HOURS_IN_DAY - 1) % HOURS_IN_DAY)}
					>
						<MinusIcon />
					</Button>
					<span className="w-14 text-center font-mono font-semibold">{hour}:00</span>
					<Button
						variant="outline"
						size="icon-sm"
						aria-label="Later"
						onClick={() => setHour((h) => (h + 1) % HOURS_IN_DAY)}
					>
						<PlusIcon />
					</Button>
				</div>
			</div>
			<div className="flex items-center gap-3 px-5 py-4">
				<BotAvatar size="lg" {...bot.avatar} />
				<div className="flex flex-col">
					<span className="font-semibold">Morning inbox sweep</span>
					<span className="text-sm text-muted-foreground">
						{bot.name}
						{/* Read out as it changes, since the controls that change it stay put. */}
						<span role="status" className="ms-3">
							{describeRoutine(repeat, pickedDays, hour)}
						</span>
					</span>
				</div>
			</div>
		</DemoCard>
	);
}
