import { ChevronLeft, ChevronRight } from "@nitric/suga-icons";
import { botPalettes } from "@sugabots/avatars";
import {
	type BotColor,
	type BotEyes,
	type BotShape,
	DEFAULT_TIME_ZONE,
	providerBuiltIn,
	type TimeZone,
	type UsageMonth,
	type UsageTotals,
	type WorkspaceUsage,
} from "@sugabots/contracts";
import { type ReactNode, Suspense, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { modelName } from "@/lib/model-providers.ts";
import { formatCount } from "@/lib/name-list.ts";
import { projectPalettes } from "@/lib/project-looks.ts";
import { PROVIDER_HUES } from "@/lib/provider-hues.ts";
import { timeZoneNames } from "@/lib/time-zones.ts";
import {
	dateIn,
	dayLabel,
	formatUsd,
	longMonthLabel,
	monthLabel,
	shiftMonth,
	useWorkspaceUsage,
} from "@/lib/usage.ts";
import { browserTimeZone } from "@/lib/workspace.ts";
import { lazyNamed } from "@/routes/lazy-screen.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { SettingsGroup, SettingsPage } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Avatar, AvatarFallback } from "@/ui/primitives/avatar.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Combobox,
	ComboboxContent,
	ComboboxEmpty,
	ComboboxInput,
	ComboboxItem,
	ComboboxList,
	ComboboxTrigger,
} from "@/ui/primitives/combobox.tsx";
import { ComparisonBar } from "@/ui/primitives/comparison-bar.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { initialOf } from "@/ui/primitives/initial.ts";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/primitives/tabs.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { ProviderTile } from "./ProviderSettings.tsx";

const BarChart = lazyNamed(() => import("@/ui/primitives/bar-chart.tsx"), "BarChart");

/** A monthly report of model requests and costs in the viewer's chosen time zone. */
export function UsageSettings({
	workspaceId,
	now = new Date(),
}: {
	workspaceId: string;
	/** The instant used to find today and the latest month in the report's calendar. */
	now?: Date;
}) {
	const [timeZone, setTimeZone] = useState(() => browserTimeZone() ?? DEFAULT_TIME_ZONE);
	const [view, setView] = useState<BreakdownView>("Bot");
	const today = dateIn(now, timeZone);
	const thisMonth = today.slice(0, 7);
	// Follow the current month across zone changes unless an earlier month was selected.
	const [earlierMonth, setEarlierMonth] = useState<UsageMonth>();
	const month = earlierMonth ?? thisMonth;
	const usage = useWorkspaceUsage(workspaceId, month, timeZone);

	return (
		<SettingsPage
			title="Usage"
			description="Model costs in US dollars. Changing the time zone affects only this report."
		>
			<Row gap={2} wrap>
				<ReportTimeZone timeZone={timeZone} onChange={setTimeZone} />
				<MonthStepper
					month={month}
					latest={thisMonth}
					onChange={(next) => setEarlierMonth(next === thisMonth ? undefined : next)}
				/>
			</Row>
			{usage.error ? (
				<Alert variant="destructive">
					<Row gap={3} wrap>
						<Text className="min-w-field flex-1 wrap-anywhere">{failureMessage(usage.error)}</Text>
						<Button
							variant="outline"
							disabled={usage.isFetching}
							onClick={() => void usage.refetch()}
						>
							Try again
						</Button>
					</Row>
				</Alert>
			) : usage.data ? (
				<>
					<UsageSummary usage={usage.data} today={today} stale={usage.isPlaceholderData} />
					<Tabs value={view} onValueChange={setView}>
						<Breakdown usage={usage.data} stale={usage.isPlaceholderData} />
					</Tabs>
				</>
			) : (
				<Skeleton aria-hidden className="h-56" />
			)}
		</SettingsPage>
	);
}

/** Keep the device's zone first, including when the browser reports an alias. */
function ReportTimeZone({
	timeZone,
	onChange,
}: {
	timeZone: TimeZone;
	onChange: (zone: TimeZone) => void;
}) {
	const [zones] = useState(() => [...new Set([timeZone, ...timeZoneNames()])]);
	return (
		<Combobox
			items={zones}
			value={timeZone}
			filter={(zone, query) =>
				zone.toLowerCase().includes(query.trim().toLowerCase().replaceAll(" ", "_"))
			}
			onValueChange={(zone: TimeZone | null, { reason }) => {
				if (zone && reason === "item-press") onChange(zone);
			}}
		>
			<ComboboxTrigger
				aria-label={`Change report time zone, ${timeZone}`}
				render={<Button variant="outline" className="max-w-full" />}
			>
				<Text className="truncate">{timeZone}</Text>
			</ComboboxTrigger>
			<ComboboxContent className="min-w-64">
				<ComboboxInput
					showTrigger={false}
					placeholder="Search time zones"
					aria-label="Search time zones"
				/>
				<ComboboxEmpty>No matching time zones</ComboboxEmpty>
				<ComboboxList>
					{(zone: TimeZone) => (
						<ComboboxItem key={zone} value={zone}>
							<Text className="wrap-anywhere">{zone}</Text>
						</ComboboxItem>
					)}
				</ComboboxList>
			</ComboboxContent>
		</Combobox>
	);
}

function MonthStepper({
	month,
	latest,
	onChange,
}: {
	month: UsageMonth;
	/** The month that is still going, past which there is nothing to show. */
	latest: UsageMonth;
	onChange: (month: UsageMonth) => void;
}) {
	return (
		<Row gap={0.5} className="ml-auto">
			<IconButton
				size="icon"
				label="Previous month"
				onClick={() => onChange(shiftMonth(month, -1))}
			>
				<ChevronLeft />
			</IconButton>
			<Text size="sm" weight="medium" align="center" aria-live="polite" className="min-w-16">
				{monthLabel(month)}
			</Text>
			<IconButton
				size="icon"
				label="Next month"
				disabled={month >= latest}
				onClick={() => onChange(shiftMonth(month, 1))}
			>
				<ChevronRight />
			</IconButton>
		</Row>
	);
}

function requestCount(totals: UsageTotals) {
	return (
		totals.reportedRequests +
		totals.estimatedRequests +
		totals.coveredRequests +
		totals.unknownCostRequests
	);
}

function costLabel(totals: UsageTotals) {
	if (!totals.reportedRequests && !totals.estimatedRequests) {
		if (totals.unknownCostRequests) return "Unknown";
		if (totals.coveredRequests) return "Covered";
	}
	return formatUsd(totals.usd);
}

function requestLabel(count: number) {
	return formatCount(count, "request", "requests");
}

/** Known amounts by source, with exclusions next to the total. */
function UsageSummary({
	usage,
	today,
	stale,
}: {
	usage: WorkspaceUsage;
	today: string;
	/** Whether this is the month before the one stepped to, shown while that one loads. */
	stale: boolean;
}) {
	const requests = requestCount(usage);
	const unknown = usage.unknownCostRequests;
	const first = usage.days[0];
	const last = usage.days.at(-1);
	const busiest = usage.days.reduce(
		(most, day) => (!most || day.usd > most.usd ? day : most),
		first,
	);
	return (
		<Surface
			as="section"
			variant="card"
			padding={4}
			aria-label={`Usage in ${longMonthLabel(usage.month)}`}
			aria-busy={stale}
			className="-mt-2 flex flex-col gap-5"
		>
			<Stack gap={1.5}>
				<Row align="baseline" gap={2} wrap>
					<Text
						as="p"
						size="3xl"
						weight="semibold"
						leading="auto"
						className="min-w-0 wrap-anywhere"
					>
						{costLabel(usage)}
					</Text>
					<Text size="sm" tone="muted">
						{requestLabel(requests)}
					</Text>
				</Row>
				{unknown > 0 && (
					<Text as="p" size="sm" tone="warning">
						This total excludes {requestLabel(unknown)} with{" "}
						{unknown === 1 ? "an unknown cost" : "unknown costs"}.
					</Text>
				)}
				<Row wrap className="gap-x-4 gap-y-1">
					{usage.reportedRequests > 0 && (
						<Text size="xs">
							Reported {formatUsd(usage.reportedUsd)} for {requestLabel(usage.reportedRequests)}
						</Text>
					)}
					{usage.estimatedRequests > 0 && (
						<Text size="xs">
							Estimated {formatUsd(usage.estimatedUsd)} for {requestLabel(usage.estimatedRequests)}
						</Text>
					)}
					{usage.coveredRequests > 0 && usage.coveredRequests < requests && (
						<Text size="xs">Covered {requestLabel(usage.coveredRequests)}</Text>
					)}
				</Row>
			</Stack>
			{stale && (
				<Text role="status" size="xs" tone="muted">
					Showing {longMonthLabel(usage.month)} while the selected month loads.
				</Text>
			)}
			{busiest && busiest.usd > 0 && (
				<Stack gap={2}>
					<Suspense fallback={<Skeleton className="h-24" />}>
						<BarChart
							label={`Daily costs in US dollars. The highest was ${formatUsd(busiest.usd)} on ${dayLabel(busiest.date)}.`}
							formatValue={formatUsd}
							data={usage.days.map((day) => ({
								label: day.unknownCostRequests
									? `${dayLabel(day.date)} (${day.unknownCostRequests} unknown)`
									: dayLabel(day.date),
								value:
									day.date > today ||
									(day.usd === 0 && (day.unknownCostRequests || day.coveredRequests))
										? null
										: day.usd,
								highlighted: day.date === today,
							}))}
						/>
					</Suspense>
					{first && last && (
						<Row aria-hidden justify="between">
							<Text size="xs" tone="muted">
								{dayLabel(first.date)}
							</Text>
							<Text size="xs" tone="muted">
								{dayLabel(last.date)}
							</Text>
						</Row>
					)}
				</Stack>
			)}
		</Surface>
	);
}

const breakdowns = ["Bot", "Model", "Day"] as const;
type BreakdownView = (typeof breakdowns)[number];

/** One line of a breakdown: what the cost was for, and how much. */
interface Line extends UsageTotals {
	key: string;
	icon?: ReactNode;
	label: string;
	sub?: string;
	color?: string;
}

function Breakdown({ usage, stale }: { usage: WorkspaceUsage; stale: boolean }) {
	return (
		<SettingsGroup
			label="Breakdown"
			action={
				<TabsList aria-label="Break the month down by">
					{breakdowns.map((view) => (
						<TabsTrigger key={view} value={view}>
							{view}
						</TabsTrigger>
					))}
				</TabsList>
			}
			note="Reported amounts come from providers. Estimates use token counts and published rates. Covered requests have no separate charge. Subscription fees and local hosting costs aren't included."
		>
			{breakdowns.map((view) => (
				<TabsContent key={view} value={view} aria-busy={stale}>
					<BreakdownList usage={usage} view={view} />
				</TabsContent>
			))}
		</SettingsGroup>
	);
}

function BreakdownList({ usage, view }: { usage: WorkspaceUsage; view: BreakdownView }) {
	const lines = linesFor(view, usage);
	if (lines.length === 0) {
		return (
			<div className="px-4 py-6">
				<Text as="p" size="sm" align="center" tone="muted">
					No model requests in {longMonthLabel(usage.month)}.
				</Text>
			</div>
		);
	}
	const largest = Math.max(...lines.map((line) => line.usd));
	return (
		<ul>
			{lines.map((line, index) => (
				<li key={line.key}>
					{index > 0 && <Separator />}
					<div className="flex min-w-0 items-center gap-3 px-4 py-3">
						{line.icon && (
							<span aria-hidden className="shrink-0">
								{line.icon}
							</span>
						)}
						<Row wrap className="min-w-0 flex-1 gap-x-3 gap-y-2 sm:flex-nowrap sm:gap-x-5">
							<Stack gap={0.5} className="min-w-0 flex-1 wrap-anywhere">
								<Text size="sm" weight="medium">
									{line.label}
								</Text>
								{line.sub && (
									<Text size="xs" tone="muted">
										{line.sub}
									</Text>
								)}
								<Text size="xs" tone="muted">
									{requestSources(line)}
								</Text>
							</Stack>
							<ComparisonBar
								value={line.usd}
								max={largest}
								color={line.color}
								className="order-last w-full sm:order-none sm:flex-1"
							/>
							<Text size="sm" align="end" className="shrink-0 sm:min-w-20">
								{costLabel(line)}
							</Text>
						</Row>
					</div>
				</li>
			))}
		</ul>
	);
}

type ModelUsage = WorkspaceUsage["models"][number];

/**
 * A color for each provider, by the order its first model comes in the
 * breakdown, which is by cost: the provider that cost most gets the first.
 * Every model through one provider shares its color; past eight they repeat.
 */
function providerColors(models: readonly ModelUsage[]): (model: ModelUsage) => string {
	const findProviderName = (model: ModelUsage) => model.builtIn ?? model.providerName ?? "removed";
	const order = [...new Set(models.map(findProviderName))];
	return (model) => {
		const hue =
			PROVIDER_HUES[order.indexOf(findProviderName(model)) % PROVIDER_HUES.length] ?? "blue";
		return projectPalettes[hue].swatch;
	};
}

function requestSources(line: UsageTotals) {
	return [
		line.reportedRequests && `${line.reportedRequests} reported`,
		line.estimatedRequests && `${line.estimatedRequests} estimated`,
		line.coveredRequests && `${line.coveredRequests} covered`,
		line.unknownCostRequests && `${line.unknownCostRequests} unknown`,
	]
		.filter(Boolean)
		.join(", ");
}

function linesFor(view: BreakdownView, usage: WorkspaceUsage): Line[] {
	switch (view) {
		case "Day":
			return usage.days
				.filter((day) => requestCount(day) > 0)
				.map((day) => ({
					...day,
					key: day.date,
					label: dayLabel(day.date),
				}));
		case "Bot": {
			const lines: Line[] = usage.bots.map((bot) => ({
				...bot,
				key: bot.botId,
				icon: <BotIcon {...bot} />,
				label: bot.name ?? "Deleted bot",
				color: bot.color ? botPalettes[bot.color].face : undefined,
			}));
			function addGroup(label: string, totals: UsageTotals | undefined, sub?: string) {
				if (!totals || !requestCount(totals)) return;
				lines.push({ ...totals, key: label, icon: <InitialAvatar name={label} />, label, sub });
			}
			addGroup("Unknown bot", usage.unknownBot);
			addGroup("Starter bots", usage.personalAssistants, "All members combined");
			addGroup("System bots", usage.systemBots, "Compaction, model tests");
			return lines;
		}
		case "Model": {
			const chooseColor = providerColors(usage.models);
			return usage.models.map((model) => {
				const label = modelName({ displayName: model.displayName, modelId: model.model });
				const providerName =
					model.providerName ??
					(model.builtIn ? providerBuiltIn(model.builtIn).name : "Removed provider");
				return {
					...model,
					key: JSON.stringify([model.model, model.builtIn, model.providerName]),
					icon: <ProviderTile name={providerName} builtIn={model.builtIn} />,
					label,
					sub: providerName,
					color: chooseColor(model),
				};
			});
		}
	}
}

function BotIcon({
	color,
	eyes,
	shape,
	name,
}: {
	color: BotColor | null;
	eyes: BotEyes | null;
	shape: BotShape | null;
	name: string | null;
}) {
	return color ? (
		<BotAvatar color={color} eyes={eyes ?? undefined} shape={shape ?? "circle"} size={24} />
	) : (
		<InitialAvatar name={name ?? "Deleted bot"} />
	);
}

function InitialAvatar({ name }: { name: string }) {
	return (
		<Avatar size="sm">
			<AvatarFallback>{initialOf(name)}</AvatarFallback>
		</Avatar>
	);
}
