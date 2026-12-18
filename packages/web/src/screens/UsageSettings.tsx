import { botPalettes } from "@sugabots/avatars";
import {
	type BotColor,
	type BotEyes,
	type BotShape,
	providerBuiltIn,
	type UsageMonth,
	type WorkspaceUsage,
} from "@sugabots/contracts";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, Suspense, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { modelName } from "@/lib/model-providers.ts";
import { formatCount } from "@/lib/name-list.ts";
import { projectPalettes } from "@/lib/project-looks.ts";
import { PROVIDER_HUES } from "@/lib/provider-hues.ts";
import {
	dateIn,
	dayLabel,
	formatUsd,
	longMonthLabel,
	monthIn,
	monthLabel,
	shiftMonth,
	timeZoneOrUtc,
	useWorkspaceUsage,
} from "@/lib/usage.ts";
import { useWorkspace } from "@/lib/workspace.ts";
import { lazyNamed } from "@/routes/lazy-screen.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { SettingsGroup, SettingsPage } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Avatar, AvatarFallback } from "@/ui/primitives/avatar.tsx";
import { Button } from "@/ui/primitives/button.tsx";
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

/**
 * What the workspace's models cost, a month at a time: the total and each
 * day's cost, then the month broken down by bot or by model. Amounts
 * are estimates from each provider's published prices; a request that could
 * not be priced is counted, not guessed at.
 */
export function UsageSettings({
	headingLevel,
	now = new Date(),
}: {
	headingLevel: 2 | 3;
	/** What decides this month and today, in the workspace's time zone. */
	now?: Date;
}) {
	const workspaceTimeZone = useWorkspace().workspace?.timeZone;
	const timeZone = workspaceTimeZone && timeZoneOrUtc(workspaceTimeZone);
	const thisMonth = timeZone && monthIn(now, timeZone);
	// Unset until a month is stepped to, so this month follows the workspace once it has loaded.
	const [steppedTo, setMonth] = useState<UsageMonth>();
	const month = steppedTo ?? thisMonth;
	const usage = useWorkspaceUsage(month);

	const stepper = month && thisMonth && (
		<MonthStepper month={month} latest={thisMonth} onChange={setMonth} />
	);

	return (
		<SettingsPage description="Estimated model costs for this workspace.">
			{usage.error ? (
				<Stack gap={4}>
					<Row justify="end">{stepper}</Row>
					<Alert variant="destructive">
						<Row gap={3} wrap>
							<Text className="min-w-field flex-1 wrap-anywhere">
								{failureMessage(usage.error)}
							</Text>
							<Button
								variant="outline"
								disabled={usage.isFetching}
								onClick={() => void usage.refetch()}
							>
								Try again
							</Button>
						</Row>
					</Alert>
				</Stack>
			) : usage.data && timeZone ? (
				<>
					<UsageSummary
						usage={usage.data}
						today={dateIn(now, timeZone)}
						stale={usage.isPlaceholderData}
						stepper={stepper}
					/>
					<Breakdown
						headingLevel={headingLevel}
						usage={usage.data}
						stale={usage.isPlaceholderData}
					/>
				</>
			) : (
				<Skeleton aria-hidden className="h-56" />
			)}
		</SettingsPage>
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
				<ChevronLeft strokeWidth={2} />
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
				<ChevronRight strokeWidth={2} />
			</IconButton>
		</Row>
	);
}

/** The month's total beside the way to another month, and a bar for each of its days. */
function UsageSummary({
	usage,
	today,
	stale,
	stepper,
}: {
	usage: WorkspaceUsage;
	today: string;
	/** Whether this is the month before the one stepped to, shown while that one loads. */
	stale: boolean;
	stepper: ReactNode;
}) {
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
			<Row gap={1} wrap>
				<Text as="p" size="3xl" weight="semibold" leading="auto" className="min-w-0 wrap-anywhere">
					{formatUsd(usage.usd)}
				</Text>
				{stepper}
			</Row>
			{stale && (
				<Text role="status" size="xs" tone="muted">
					Showing {longMonthLabel(usage.month)} while the selected month loads.
				</Text>
			)}
			{busiest && busiest.usd > 0 && (
				<Stack gap={2}>
					<Suspense fallback={<Skeleton className="h-24" />}>
						<BarChart
							label={`Daily spending in US dollars. The most was ${formatUsd(busiest.usd)} on ${dayLabel(busiest.date)}.`}
							formatValue={formatUsd}
							data={usage.days.map((day) => ({
								label: dayLabel(day.date),
								value: day.date > today ? null : day.usd,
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

type BreakdownView = "bot" | "model";

/** One line of a breakdown: what the cost was for, and how much. */
interface Line {
	key: string;
	icon: ReactNode;
	label: string;
	sub?: string;
	color?: string;
	usd: number;
	unknownCostRequests: number;
}

const SYSTEM_BOTS_WORK = "Compaction, model tests";

const PERSONAL_ASSISTANTS_WORK = "Everyone's, together";

function Breakdown({
	headingLevel,
	usage,
	stale,
}: {
	headingLevel: 2 | 3;
	usage: WorkspaceUsage;
	stale: boolean;
}) {
	return (
		<Tabs defaultValue="bot">
			<SettingsGroup
				headingLevel={headingLevel}
				label="Breakdown"
				action={
					<TabsList aria-label="Break the month down by">
						<TabsTrigger value="bot">Bot</TabsTrigger>
						<TabsTrigger value="model">Model</TabsTrigger>
					</TabsList>
				}
				note={footnote(usage.unknownCostRequests)}
			>
				<TabsContent value="bot" aria-busy={stale}>
					<BreakdownList usage={usage} view="bot" />
				</TabsContent>
				<TabsContent value="model" aria-busy={stale}>
					<BreakdownList usage={usage} view="model" />
				</TabsContent>
			</SettingsGroup>
		</Tabs>
	);
}

function BreakdownList({ usage, view }: { usage: WorkspaceUsage; view: BreakdownView }) {
	const lines = linesFor(view, usage);
	if (lines.length === 0) {
		return (
			<div className="px-4 py-6">
				<Text as="p" size="sm" align="center" tone="muted">
					Nothing was spent in {longMonthLabel(usage.month)}.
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
						<span aria-hidden className="shrink-0">
							{line.icon}
						</span>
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
							</Stack>
							<ComparisonBar
								value={line.usd}
								max={largest}
								color={line.color}
								className="order-last w-full sm:order-none sm:flex-1"
							/>
							<Text size="sm" align="end" className="shrink-0 sm:min-w-20">
								{line.usd === 0 && line.unknownCostRequests > 0
									? "Not priced"
									: formatUsd(line.usd)}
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

function linesFor(view: BreakdownView, usage: WorkspaceUsage): Line[] {
	const spent = (line: Line) => line.usd > 0 || line.unknownCostRequests > 0;
	// Each is its own member's, so they are shown together, never one by one.
	const personalAssistants: Line = {
		key: "personal-assistants",
		icon: <InitialAvatar name="Personal Assistants" />,
		label: "Personal Assistants",
		sub: PERSONAL_ASSISTANTS_WORK,
		...usage.personalAssistants,
	};
	const systemBots: Line = {
		key: "system-bots",
		icon: <InitialAvatar name="System bots" />,
		label: "System bots",
		sub: SYSTEM_BOTS_WORK,
		...usage.systemBots,
	};
	const withSystemBots = (lines: Line[]) => [
		...lines,
		...[personalAssistants, systemBots].filter(spent),
	];

	switch (view) {
		case "bot":
			return withSystemBots(
				usage.bots.map((bot) => ({
					key: bot.botId,
					icon: <BotIcon color={bot.color} eyes={bot.eyes} shape={bot.shape} name={bot.name} />,
					label: bot.name ?? "Deleted bot",
					color: bot.color ? botPalettes[bot.color].face : undefined,
					usd: bot.usd,
					unknownCostRequests: bot.unknownCostRequests,
				})),
			);
		case "model": {
			const chooseColor = providerColors(usage.models);
			return usage.models.map((model) => {
				const label = modelName({ displayName: model.displayName, modelId: model.model });
				const providerName =
					model.providerName ??
					(model.builtIn ? providerBuiltIn(model.builtIn).name : "Removed provider");
				return {
					key: `${model.model}:${model.providerName}`,
					icon: <ProviderTile name={providerName} builtIn={model.builtIn} />,
					label,
					sub: providerName,
					color: chooseColor(model),
					usd: model.usd,
					unknownCostRequests: model.unknownCostRequests,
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

function footnote(unknownCostRequests: number): string {
	const unknownCost =
		unknownCostRequests === 0
			? ""
			: ` ${formatCount(unknownCostRequests, "request", "requests")} ${unknownCostRequests === 1 ? "has" : "have"} an unknown cost and ${unknownCostRequests === 1 ? "isn't" : "aren't"} included.`;
	return `Estimated from each provider's published prices.${unknownCost} Your provider bills you directly.`;
}
