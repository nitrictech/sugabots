import type { Automation, Bot, ListedAutomation } from "@sugabots/contracts";
import { cn } from "cn";
import { RefreshCcw } from "lucide-react";
import { type ReactElement, type ReactNode, useId, useState } from "react";
import { useAutomations } from "@/lib/automations.ts";
import { useProjectChats } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import {
	ownerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useLeadBot,
} from "@/lib/resource-owner.tsx";
import { automationStartsLabel } from "@/lib/routine-schedule.ts";
import { AutomationMoreMenu } from "@/screens/AutomationMoreMenu.tsx";
import { automationOutcome, RunStatus } from "@/screens/AutomationRun.tsx";
import { ProblemMark } from "@/shell/attention-dot.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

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
	const chosen = selectedAutomationId !== undefined || making;
	const newAutomation = resourcePermissions(owner).manageAutomations && (
		<PageAddButton render={ownerLink(owner, { page: "newAutomation" })}>
			New automation
		</PageAddButton>
	);
	const none = list.automations?.length === 0;
	return (
		<div className="flex min-h-0 min-w-0 flex-1">
			<DirectoryPage
				hidden={chosen}
				title="Automations"
				place={{ kind: "owner", owner }}
				actions={newAutomation}
			>
				{none ? (
					<NoAutomations
						title={`No automations for ${name} yet`}
						ownerName={name}
						canCreate={resourcePermissions(owner).manageAutomations}
					/>
				) : (
					<>
						{list.isError && <Alert variant="destructive">Automations couldn't be loaded.</Alert>}
						<DirectoryGroup>
							{automations.map((row) => (
								<AutomationRow key={row.automation.id} row={row} owner={owner} />
							))}
						</DirectoryGroup>
					</>
				)}
			</DirectoryPage>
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
	bot: Bot;
	definition: Automation | undefined;
};

/**
 * A bot's or a project's automations as its Automations list shows them, or
 * undefined until they are loaded, each with how it stands for whoever may
 * read its runs. A bot's come with its chats; somebody who manages the
 * automations of a bot they do not reach, as an administrator does another
 * member's personal bot, reads them as they are set up, as a project's are,
 * each run by its lead bot.
 */
export function useListedAutomations(owner: ResourceOwner): {
	automations: ShownAutomation[] | undefined;
	isError: boolean;
} {
	const fromChats = "bot" in owner && owner.bot.permissions.talk ? owner.bot : undefined;
	const chats = useProjectChats(fromChats?.defaultProjectId);
	const definitions = useAutomations(resourceProjectId(owner));
	const runner = useLeadBot(owner);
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
		automations:
			runner &&
			definitions.data?.map((automation) => ({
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

/** Explain how automations work before the first one has been created. */
export function NoAutomations({
	title,
	ownerName,
	canCreate,
}: {
	title: string;
	ownerName: string;
	canCreate: boolean;
}) {
	return (
		<EmptyState title={title} icon={<RefreshCcw strokeWidth={1.75} />}>
			An automation runs on a timetable, or when a webhook or a GitHub event arrives, and posts what
			it did to its own feed.
			{!canCreate && <> Ask someone who manages {ownerName} to set one up.</>}
		</EmptyState>
	);
}

/** Open the automation or its feed. Its menu acts on that automation independently of the link. */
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
	render?: ReactElement;
	/** Opens its copy once Duplicate has made it; its page, unless given. */
	onDuplicated?: (copy: Automation) => void;
}) {
	const [duplicateFailure, setDuplicateFailure] = useState<unknown>();
	// How it last ran is history, left out for somebody who may not read it.
	const lastRun = row.status?.latestRun ?? undefined;
	const outcome = automationOutcome(row.automation);
	const when =
		(row.definition && automationStartsLabel(row.definition)) ??
		(row.status?.latestRun === null ? "Not run yet" : undefined);
	// Gone wrong: its last run failed, or it paused itself after failing again.
	const problem =
		outcome === "pausedAfterFailures"
			? "Paused after its runs kept failing"
			: outcome === "on" && lastRun?.state === "failed"
				? "Its last run failed"
				: undefined;
	const why = problem && lastRun?.state === "failed" ? lastRun.error : null;
	const instructions = row.definition?.instructions.trim();
	const instructionsId = useId();
	return (
		<DirectoryRow
			render={render ?? ownerLink(owner, { page: "automation", automationId: row.automation.id })}
			aria-describedby={instructions ? instructionsId : undefined}
			icon={<BotAvatar color={row.bot.color} eyes={row.bot.eyes} shape={row.bot.shape} size={24} />}
			name={
				<span className="flex items-center gap-1.5">
					{row.mentionsYou ? (
						<Text weight="semibold">
							{row.automation.name}
							<span className="sr-only">, mentions you</span>
						</Text>
					) : (
						row.automation.name
					)}
					{problem && <ProblemMark label={problem} />}
				</span>
			}
			details={
				<>
					{when && <span className="block">{when}</span>}
					{instructions && (
						<span id={instructionsId} aria-hidden className="line-clamp-2">
							{instructions}
						</span>
					)}
					{why && (
						<Text className="block" tone="destructive">
							{why}
						</Text>
					)}
				</>
			}
			error={duplicateFailure === undefined ? undefined : failureMessage(duplicateFailure)}
			status={<RunStatus outcome={outcome} />}
			actions={
				resourcePermissions(owner).manageAutomations &&
				row.definition && (
					<AutomationMoreMenu
						owner={owner}
						automation={row.definition}
						chatId={row.chat?.id}
						onDuplicated={onDuplicated}
						onFailure={setDuplicateFailure}
						className="max-md:hidden"
					/>
				)
			}
		/>
	);
}
