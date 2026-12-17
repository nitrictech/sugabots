import type { Automation, ListedAutomation } from "@sugabots/contracts";
import { cn } from "cn";
import { CircleAlert, RefreshCcw } from "lucide-react";
import { type ReactElement, type ReactNode, useRef, useState } from "react";
import { useAutomationActions, useAutomations } from "@/lib/automations.ts";
import { useProjectChats, useRefreshAutomationFeed } from "@/lib/chats.ts";
import { API_DID_NOT_ANSWER, failureMessage } from "@/lib/failure.ts";
import {
	OwnerLink,
	ownerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { automationStartsLabel } from "@/lib/routine-schedule.ts";
import { useSaving } from "@/lib/saving.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import {
	AutomationActions,
	DeleteAutomationDialog,
	DuplicateItem,
	RenameAutomationForm,
} from "@/screens/AutomationActions.tsx";
import { buildAutomationCopy } from "@/screens/AutomationEditor.tsx";
import { automationOutcome, RUN_OUTCOME_LABELS } from "@/screens/AutomationRun.tsx";
import { OwnerCrumb } from "@/shell/BotCrumb.tsx";
import { DirectoryBody, Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from "@/ui/primitives/empty.tsx";
import { Item, ItemMedia } from "@/ui/primitives/item.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

type Loading = "loading" | "failed";

/**
 * Lists a bot's or a project's automations, each with how it stands. One
 * chosen, or one being made, takes the list's place as `children`.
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
	const projectId = resourceProjectId(owner);
	const list = useListedAutomations(owner);
	const siblingNames = useAutomations(projectId).data?.map(({ name }) => name) ?? [];
	const { create, remove } = useAutomationActions();
	const renameListedAutomation = useRenameListedAutomation(projectId, list.automations);
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const mayManage = resourcePermissions(owner).manageAutomations;
	if (selectedAutomationId !== undefined || making) {
		return <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>;
	}
	return (
		<AutomationListView
			owner={owner}
			automations={list.automations ?? (list.isError ? "failed" : "loading")}
			newAutomation={mayManage ? <NewAutomationLink owner={owner} /> : undefined}
			renameAutomation={mayManage ? renameListedAutomation : undefined}
			duplicateAutomation={
				mayManage
					? async (automation) => {
							const { automation: copy } = await create.mutateAsync({
								projectId,
								json: buildAutomationCopy(automation, siblingNames),
							});
							await navigateToOwnerPage(owner, { page: "automation", automationId: copy.id });
						}
					: undefined
			}
			deleteAutomation={
				mayManage ? (automationId) => remove.mutateAsync({ projectId, automationId }) : undefined
			}
		/>
	);
}

/** New automation, which opens the form for one in the list's place. */
export function NewAutomationLink({ owner }: { owner: ResourceOwner }) {
	return (
		<OwnerLink
			owner={owner}
			to={{ page: "newAutomation" }}
			className={buttonVariants({ size: "sm" })}
		>
			New automation
		</OwnerLink>
	);
}

/** What a row's ⋯ does, each for those who may. */
interface RowActions {
	/** Renames it, and its feed with it. Without it, no row has Rename automation. */
	renameAutomation?: (automationId: string, name: string) => Promise<unknown>;
	/** Makes a paused copy, then opens it. Without it, no row has Duplicate. */
	duplicateAutomation?: (automation: Automation) => Promise<unknown>;
	/** Without it, no row has Delete. */
	deleteAutomation?: (automationId: string) => Promise<unknown>;
}

interface AutomationDirectoryProps extends RowActions {
	owner: ResourceOwner;
	/** By name. */
	automations: readonly ShownAutomation[] | Loading;
	/** Without it, there is no New automation. */
	newAutomation?: ReactNode;
}

/** A bot's or a project's automations by name, filtered in place, or how one is made while there are none. */
export function AutomationListView(directory: AutomationDirectoryProps) {
	const { owner, automations, newAutomation } = directory;
	const name = ownerName(owner);
	const empty = automations !== "loading" && automations !== "failed" && automations.length === 0;
	return (
		<Page
			title="Automations"
			parent={<OwnerCrumb owner={owner} />}
			place={{ kind: "owner", owner }}
		>
			{empty ? (
				<NoAutomations
					title={`No automations for ${name} yet`}
					ownerName={name}
					page="fill"
					create={newAutomation ? { newAutomation } : undefined}
				/>
			) : (
				<AutomationDirectory {...directory} />
			)}
		</Page>
	);
}

function AutomationDirectory({
	owner,
	automations,
	newAutomation,
	renameAutomation,
	duplicateAutomation,
	deleteAutomation,
}: AutomationDirectoryProps) {
	const { dialog, openDialog, closeDialog } = useRowDialog();
	const loaded = automations === "loading" || automations === "failed" ? [] : automations;
	const search = useSearchFilter(loaded, (row) => [row.automation.name]);
	// Kept in the list's order, by name, rather than best match first.
	const matched = new Set(search.matches);
	return (
		<DirectoryBody>
			<Stack gap={4}>
				<Row justify="between" gap={2}>
					{/* The page header already announces the title. */}
					<Text aria-hidden size="2xl" weight="semibold">
						Automations
					</Text>
					{/* An empty list moves New automation into the empty state. */}
					{automations !== "loading" && newAutomation}
				</Row>
				{loaded.length > 0 && (
					<FilterField label="Filter automations" value={search.query} onChange={search.setQuery} />
				)}
			</Stack>
			{automations === "failed" ? (
				<Alert variant="destructive">
					<CircleAlert />
					<AlertTitle>Couldn't load the automations</AlertTitle>
					<AlertDescription>{API_DID_NOT_ANSWER}</AlertDescription>
				</Alert>
			) : automations === "loading" ? (
				<Empty>
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<Spinner />
						</EmptyMedia>
						<EmptyTitle>Loading automations…</EmptyTitle>
					</EmptyHeader>
				</Empty>
			) : search.searching && matched.size === 0 ? (
				<Empty role="status">
					<EmptyHeader>
						<EmptyTitle>{noMatchesLabel("automations", search.query)}</EmptyTitle>
					</EmptyHeader>
				</Empty>
			) : (
				<AutomationRows
					owner={owner}
					automations={automations.filter((row) => matched.has(row))}
					onRename={renameAutomation && ((automation) => openDialog("rename", automation))}
					onDelete={deleteAutomation && ((automation) => openDialog("delete", automation))}
					duplicateAutomation={duplicateAutomation}
				/>
			)}
			<AutomationRowDialog
				dialog={dialog}
				onClose={closeDialog}
				renameAutomation={renameAutomation}
				deleteAutomation={deleteAutomation}
			/>
		</DirectoryBody>
	);
}

/**
 * One of the automations a list shows, with how it is set up, which says when
 * it runs, once that is loaded.
 */
type ShownAutomation = Omit<ListedAutomation, "status"> & {
	/** Missing for an automation whose runs the member may not read. */
	status?: ListedAutomation["status"];
	definition: Automation | undefined;
};

/**
 * A bot's or a project's automations as its Automations list shows them, or
 * undefined until they are loaded, each with how it stands for whoever may
 * read its runs. A bot's come with its chats; somebody who manages the
 * automations of a bot they do not reach, as an administrator does another
 * member's personal bot, reads them as they are set up, as a project's are.
 */
export function useListedAutomations(owner: ResourceOwner): {
	automations: ShownAutomation[] | undefined;
	isError: boolean;
} {
	const fromChats = "bot" in owner && owner.bot.permissions.talk ? owner.bot : undefined;
	const chats = useProjectChats(fromChats?.defaultProjectId);
	const definitions = useAutomations(resourceProjectId(owner));
	if (fromChats) {
		const definitionById = new Map(
			definitions.data?.map((automation) => [automation.id, automation]),
		);
		return {
			automations: chats.data?.automations.map((row) => ({
				...row,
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
			definition: automation,
			chat: null,
			mentionsYou: false,
			...(automation.status && { status: automation.status }),
		})),
		isError: definitions.isError,
	};
}

/**
 * Renames one of the automations `useListedAutomations` gives, then fetches
 * its feed again, since the feed shows its name.
 */
export function useRenameListedAutomation(
	projectId: string,
	automations: readonly ShownAutomation[] | undefined,
) {
	const { update } = useAutomationActions();
	const refreshFeed = useRefreshAutomationFeed();
	return async (automationId: string, name: string) => {
		await update.mutateAsync({ projectId, automationId, json: { name } });
		const feed = automations?.find((row) => row.automation.id === automationId)?.chat;
		if (feed) await refreshFeed(feed.id);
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
		/** New automation: a link to the form, or a button that opens it. */
		newAutomation: ReactNode;
		/** Who could set one up instead, such as the bot, linked to it. */
		whoToAsk?: ReactNode;
	};
}) {
	return (
		<EmptyState
			title={title}
			page={page}
			icon={<RefreshCcw strokeWidth={1.75} />}
			actions={
				create && (
					<>
						{create.newAutomation}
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

/** A row's Rename automation or Delete, kept while its dialog closes so the dialog keeps its words. */
interface RowDialog {
	action: "rename" | "delete";
	automation: ShownAutomation["automation"];
	open: boolean;
	/** Counts openings, so each starts afresh rather than with the last one's draft or failure. */
	opening: number;
}

/**
 * Which row's Rename automation or Delete is open. The list keeps it, rather
 * than its rows, so the dialog stays while a rename or delete takes its row
 * out of what the filter shows.
 */
export function useRowDialog() {
	const [dialog, setDialog] = useState<RowDialog>();
	const openings = useRef(0);
	function openDialog(action: RowDialog["action"], automation: RowDialog["automation"]) {
		openings.current += 1;
		setDialog({ action, automation, open: true, opening: openings.current });
	}
	const closeDialog = () => setDialog((shown) => shown && { ...shown, open: false });
	return { dialog, openDialog, closeDialog };
}

/** The dialog `useRowDialog` has open, for the row actions given. */
export function AutomationRowDialog({
	dialog,
	onClose,
	renameAutomation,
	deleteAutomation,
}: Pick<RowActions, "renameAutomation" | "deleteAutomation"> & {
	dialog: RowDialog | undefined;
	onClose: () => void;
}) {
	if (dialog?.action === "rename" && renameAutomation) {
		return (
			<Dialog
				key={dialog.opening}
				open={dialog.open}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
			>
				<RenameAutomationForm
					name={dialog.automation.name}
					onRename={(name) => renameAutomation(dialog.automation.id, name)}
					onRenamed={onClose}
				/>
			</Dialog>
		);
	}
	if (dialog?.action === "delete" && deleteAutomation) {
		return (
			<DeleteAutomationDialog
				key={dialog.opening}
				name={dialog.automation.name}
				open={dialog.open}
				onOpenChange={(open) => {
					if (!open) onClose();
				}}
				onDelete={() => deleteAutomation(dialog.automation.id)}
			/>
		);
	}
	return null;
}

/**
 * Automations as rows, each a link to its automation: its page, or where
 * `render` links instead, such as beside a chat. A row's ⋯ has the actions
 * given, once its automation's setup is loaded.
 */
export function AutomationRows({
	owner,
	automations,
	render,
	onRename,
	onDelete,
	duplicateAutomation,
}: Pick<RowActions, "duplicateAutomation"> & {
	owner: ResourceOwner;
	automations: readonly ShownAutomation[];
	/** The link each row is, given its automation's id; to its page, unless given. */
	render?: (automationId: string) => ReactElement;
	/** Opens a row's Rename automation. Without it, no row has it. */
	onRename?: (automation: ShownAutomation["automation"]) => void;
	/** Opens a row's Delete. Without it, no row has it. */
	onDelete?: (automation: ShownAutomation["automation"]) => void;
}) {
	return (
		<ul className="flex flex-col gap-1">
			{automations.map((row) => (
				<AutomationRow
					key={row.automation.id}
					row={row}
					render={
						render?.(row.automation.id) ??
						ownerLink(owner, { page: "automation", automationId: row.automation.id })
					}
					onRename={onRename && (() => onRename(row.automation))}
					onDelete={onDelete && (() => onDelete(row.automation))}
					duplicateAutomation={duplicateAutomation}
				/>
			))}
		</ul>
	);
}

/**
 * An automation: its name, and whether it runs and when; while it is failing,
 * why. Its name is bolder while a message in its feed that the viewer hasn't
 * read mentions them. The whole row is `render`. Its ⋯ stays a separate
 * keyboard stop, and why its Duplicate failed shows under the row.
 */
function AutomationRow({
	row,
	render,
	onRename,
	onDelete,
	duplicateAutomation,
}: Pick<RowActions, "duplicateAutomation"> & {
	row: ShownAutomation;
	render: ReactElement;
	onRename: (() => void) | undefined;
	onDelete: (() => void) | undefined;
}) {
	// Each row makes its own copy, so one waiting or failing leaves the others' Duplicate alone.
	const duplicating = useSaving();
	const { definition } = row;
	const actions = definition && (onRename || duplicateAutomation || onDelete) && (
		<AutomationActions
			label={`Automation actions for ${row.automation.name}`}
			onRename={onRename}
			onDelete={onDelete}
		>
			{duplicateAutomation && (
				<DuplicateItem
					duplicating={duplicating.pending}
					onDuplicate={() => void duplicating.save(() => duplicateAutomation(definition))}
				/>
			)}
		</AutomationActions>
	);
	const outcome = automationOutcome(row.automation);
	// How it last ran is history, left out for somebody who may not read it.
	const lastRun = row.status?.latestRun ?? undefined;
	const when =
		(row.definition && automationStartsLabel(row.definition)) ??
		(row.status?.latestRun === null ? "Not run yet" : undefined);
	// Gone wrong: it paused itself after failing again and again, or its last run failed.
	const problem =
		outcome === "pausedAfterFailures"
			? "Paused after its runs kept failing"
			: outcome === "on" && lastRun?.state === "failed"
				? "Its last run failed"
				: undefined;
	const why = problem && lastRun?.state === "failed" ? lastRun.error : undefined;
	// Paused after failures is what the problem under it says.
	const details = [
		outcome === "pausedAfterFailures" ? undefined : RUN_OUTCOME_LABELS[outcome],
		when,
	].filter((part) => part !== undefined);
	return (
		<li>
			<div className="relative">
				<Item size="xs" render={render} className="flex-nowrap">
					<Row gap={3} className={cn("min-w-0 flex-1", actions && "me-9")}>
						<ItemMedia variant="icon">
							<Surface variant="muted" padding={2} radius="md" aria-hidden>
								<RefreshCcw />
							</Surface>
						</ItemMedia>
						<Stack gap={0.5} className="min-w-0 flex-1">
							<Text weight={row.mentionsYou ? "semibold" : "medium"} className="wrap-anywhere">
								{row.automation.name}
								{row.mentionsYou && <span className="sr-only">, mentions you</span>}
							</Text>
							{details.length > 0 && (
								<Text tone="muted" size="xs" className="wrap-anywhere">
									<SpacedText parts={details} />
								</Text>
							)}
							{problem && (
								<Text tone="destructive" size="xs" className="wrap-anywhere">
									<SpacedText parts={[problem, why]} />
								</Text>
							)}
						</Stack>
					</Row>
				</Item>
				{actions && (
					<div className="absolute inset-y-0 end-0 flex w-11 items-center justify-center">
						{actions}
					</div>
				)}
			</div>
			{/* Outside the row's link, so it isn't read as part of the automation. */}
			{duplicating.failure !== undefined && (
				<Alert variant="destructive" className="mt-1">
					{failureMessage(duplicating.failure)}
				</Alert>
			)}
		</li>
	);
}
