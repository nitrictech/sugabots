import { useRender } from "@base-ui/react/use-render";
import type { Automation, Bot, ListedAutomation } from "@sugabots/contracts";
import { cn } from "cn";
import { RefreshCcw } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useAutomations } from "@/lib/automations.ts";
import { useProjectChats } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import {
	automationBotProblem,
	ownerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useDefaultBot,
} from "@/lib/resource-owner.tsx";
import { automationStartsLabel } from "@/lib/routine-schedule.ts";
import { AutomationMoreMenu } from "@/screens/AutomationMoreMenu.tsx";
import { automationOutcome, RunStatus } from "@/screens/AutomationRun.tsx";
import { ProblemMark } from "@/shell/attention-dot.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { OwnerCrumb } from "@/shell/BotCrumb.tsx";
import { PageHeader } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";

/**
 * A bot's or a project's automations as a page, each with how it stands. One
 * chosen, or one being made, takes the page's place as `children`, its
 * breadcrumb the way back. With no automations, the page says how one is made.
 */
export function AutomationsPage({
	owner,
	selectedAutomationId,
	making = false,
	children,
}: {
	owner: ResourceOwner;
	selectedAutomationId: string | undefined;
	/** Whether an automation is being made, which takes the list's place as an open one does. */
	making?: boolean;
	children: ReactNode;
}) {
	const list = useListedAutomations(owner);
	const automations = list.automations ?? [];
	const name = ownerName(owner);
	// "Growth Desk / Automations" from a tablet up; a phone, with no room for the breadcrumb, names the owner.
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const title = phone ? `${name}'s automations` : "Automations";
	const chosen = selectedAutomationId !== undefined || making;
	const newAutomation = resourcePermissions(owner).manageAutomations && (
		<PageAddButton render={ownerLink(owner, { page: "newAutomation" })}>
			New automation
		</PageAddButton>
	);
	const none = list.automations?.length === 0;
	return (
		<div className="flex min-h-0 min-w-0 flex-1">
			<section
				aria-label="Automations"
				className={cn("flex min-h-0 min-w-0 flex-1 flex-col", chosen && "hidden")}
			>
				<PageHeader
					title={title}
					parent={<OwnerCrumb owner={owner} />}
					place={{ kind: "owner", owner }}
					actions={newAutomation}
				/>
				{none ? (
					<NoAutomations
						title={`No automations for ${name} yet`}
						ownerName={name}
						page="fill"
						create={
							resourcePermissions(owner).manageAutomations
								? { newAutomation: ownerLink(owner, { page: "newAutomation" }) }
								: undefined
						}
					/>
				) : (
					<ul className="tab-bar-clearance m-0 flex min-h-0 w-full flex-1 list-none flex-col gap-0.5 overflow-y-auto p-2 md:mx-auto md:max-w-3xl md:pt-4">
						{list.isError && (
							<li className="px-2.5 py-2 text-xs text-muted-foreground">
								Automations couldn't be loaded.
							</li>
						)}
						{automations.map((row) => (
							<li key={row.automation.id}>
								<AutomationRow row={row} owner={owner} />
							</li>
						))}
					</ul>
				)}
			</section>
			<div className={cn("flex min-w-0 flex-1 flex-col", !chosen && "hidden")}>{children}</div>
		</div>
	);
}

/**
 * One of the automations a list shows, with the bot that runs it, and how it
 * is set up, which says when it runs, once that is loaded.
 */
type ShownAutomation = Omit<ListedAutomation, "status"> & {
	/** Missing for an automation whose runs the member may not read. */
	status?: ListedAutomation["status"];
	bot: Bot | undefined;
	definition: Automation | undefined;
};

/**
 * A bot's or a project's automations as its Automations list shows them, or
 * undefined until they are loaded, each with how it stands for whoever may
 * read its runs. A bot's come with its chats; somebody who manages the
 * automations of a bot they do not reach, as an administrator does another
 * member's personal bot, reads them as they are set up, as a project's are,
 * each run by its default bot.
 */
export function useListedAutomations(owner: ResourceOwner): {
	automations: ShownAutomation[] | undefined;
	isError: boolean;
} {
	const fromChats = "bot" in owner && owner.bot.permissions.talk ? owner.bot : undefined;
	const chats = useProjectChats(fromChats?.defaultProjectId ?? undefined);
	const definitions = useAutomations(resourceProjectId(owner));
	const runner = useDefaultBot(owner);
	if (fromChats) {
		const definitionById = new Map(
			definitions.data?.map((automation) => [automation.id, automation]),
		);
		return {
			automations: chats.data?.automations.map((row) => ({
				...row,
				bot: fromChats,
				definition: definitionById.get(row.automation.id),
			})),
			isError: chats.isError,
		};
	}
	return {
		automations: definitions.data?.map((automation) => ({
			automation: {
				id: automation.id,
				name: automation.name,
				state: automation.state,
				pausedAfterFailures: automation.pausedAfterFailures,
			},
			bot: runner,
			definition: automation,
			chat: null,
			mentionsYou: false,
			...(automation.status && { status: automation.status }),
		})),
		isError: definitions.isError,
	};
}

/**
 * No automations yet, what one does, and how one is made: for someone who may
 * make one, New automation, with asking the bot instead under it when
 * `whoToAsk` is given. Anyone else is sent to whoever manages the bot or
 * project.
 */
export function NoAutomations({
	title,
	ownerName,
	page,
	create,
}: {
	title: string;
	/** The bot's or project's name, whose managers make its automations. */
	ownerName: string;
	/** As `EmptyState`'s: standing in for a whole page. */
	page?: "min" | "fill";
	/** For a viewer who may manage the bot's automations; omitted for anyone else. */
	create?: {
		/** The element New automation is, such as a link to the form or a button that opens it. */
		newAutomation: useRender.RenderProp;
		/** Who could set one up instead, such as the bot, linked to it. */
		whoToAsk?: ReactNode;
	};
}) {
	const newAutomation = useRender({
		enabled: create !== undefined,
		render: create?.newAutomation,
		props: { className: buttonVariants({ size: "sm" }), children: "New automation" },
	});
	return (
		<EmptyState
			title={title}
			page={page}
			icon={<RefreshCcw strokeWidth={1.75} />}
			actions={
				create && (
					<>
						{newAutomation}
						{create.whoToAsk && <span>Or ask {create.whoToAsk} to set one up.</span>}
					</>
				)
			}
		>
			An automation runs on a timetable, or when a webhook or a GitHub event arrives, and posts what
			it did to its own feed.
			{!create && <> Ask someone who manages {ownerName} to set one up.</>}
		</EmptyState>
	);
}

/**
 * An automation: the bot that runs it, its name, the start of its
 * instructions, and under them whether it runs and when, with a mark when it
 * is failing and why. A paused one is greyer; one whose feed mentions the
 * viewer is bright. It opens the automation's own page, or does what `render`
 * does instead, such as opening its feed beside a chat. Its ⋯, for somebody who may manage it, sits above the row, so no
 * button is inside the link; a phone has it on the automation's page instead.
 */
export function AutomationRow({
	row,
	owner,
	render,
	onDuplicated,
}: {
	row: ShownAutomation;
	/** The bot or project whose automation it is. */
	owner: ResourceOwner;
	/** The element the row is, such as a button that opens the automation where the list is. */
	render?: useRender.RenderProp;
	/** Opens its copy once Duplicate has made it; its page, unless given. */
	onDuplicated?: (copy: Automation) => void;
}) {
	const [duplicateFailure, setDuplicateFailure] = useState<unknown>();
	// How it last ran is history, left out for somebody who may not read it.
	const lastRun = row.status?.latestRun ?? undefined;
	const outcome = automationOutcome(row.automation);
	const paused = outcome !== "on";
	const when =
		(row.definition && automationStartsLabel(row.definition)) ??
		(row.status?.latestRun === null ? "Not run yet" : undefined);
	// Gone wrong: its last run failed, or it paused itself after failing again.
	const missing = automationBotProblem(owner);
	const problem =
		missing ??
		(outcome === "pausedAfterFailures"
			? "Paused after its runs kept failing"
			: outcome === "on" && lastRun?.state === "failed"
				? "Its last run failed"
				: undefined);
	const why = missing ?? (problem && lastRun?.state === "failed" ? lastRun.error : null);
	const instructions = row.definition?.instructions.trim();
	const instructionsId = useId();
	const opener = useRender({
		render: render ?? ownerLink(owner, { page: "automation", automationId: row.automation.id }),
		props: {
			// Its name says which it is and how it stands; its instructions describe it.
			"aria-describedby": instructions ? instructionsId : undefined,
			// Its link covers the whole row; the ⋯ sits above it.
			className:
				"focus-ring flex min-w-0 flex-col gap-0.5 rounded-sm text-left after:absolute after:inset-0 after:rounded-lg",
			children: (
				<>
					<span className="flex min-w-0 items-baseline gap-2">
						<span
							className={cn(
								"min-w-0 flex-1 truncate-fade text-xs",
								row.mentionsYou
									? "text-foreground"
									: paused
										? "text-muted-foreground"
										: "text-muted-foreground",
								row.mentionsYou && "font-semibold",
							)}
						>
							{row.automation.name}
							{row.mentionsYou && <span className="sr-only">, mentions you</span>}
						</span>
						{problem && (
							<span className="flex shrink-0 self-center">
								<ProblemMark label={problem} />
							</span>
						)}
					</span>
					{instructions && (
						<span
							id={instructionsId}
							aria-hidden
							className="line-clamp-2 text-muted-foreground text-xs"
						>
							{instructions}
						</span>
					)}
					<span className="flex min-w-0 items-center gap-3 text-xs">
						<RunStatus outcome={outcome} />
						{when && <span className="min-w-0 truncate text-muted-foreground">{when}</span>}
					</span>
					{/* Why, in its own words, so what to do about it is on the list. */}
					{why && <span className="line-clamp-2 text-destructive text-xs">{why}</span>}
				</>
			),
		},
	});
	return (
		<div className="relative flex w-full gap-2.5 rounded-lg p-2.5 transition-colors hover:bg-accent">
			{row.bot ? (
				<BotAvatar
					color={row.bot.color}
					eyes={row.bot.eyes}
					shape={row.bot.shape}
					size={20}
					className={cn("shrink-0", paused && "opacity-50")}
				/>
			) : (
				<RefreshCcw aria-hidden size={20} className="shrink-0" />
			)}
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				{opener}
				{/* Outside the link, so it isn't read as part of the automation. */}
				{duplicateFailure !== undefined && (
					<p role="alert" className="m-0 text-destructive text-xs">
						{failureMessage(duplicateFailure)}
					</p>
				)}
			</div>
			{resourcePermissions(owner).manageAutomations && row.definition && (
				<span className="relative flex shrink-0 self-start">
					<AutomationMoreMenu
						owner={owner}
						automation={row.definition}
						chatId={row.chat?.id}
						onDuplicated={onDuplicated}
						onFailure={setDuplicateFailure}
						className="max-md:hidden"
					/>
				</span>
			)}
		</div>
	);
}
