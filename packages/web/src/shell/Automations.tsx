import type { Automation, ListedAutomation } from "@sugabots/contracts";
import { cn } from "cn";
import { CircleAlert, RefreshCcw } from "lucide-react";
import { type ReactElement, type ReactNode, useEffect, useRef, useState } from "react";
import { useAutomationActions, useAutomations } from "@/lib/automations.ts";
import { useProjectChats, useRefreshAutomationFeed } from "@/lib/chats.ts";
import { API_DID_NOT_ANSWER, failureMessage } from "@/lib/failure.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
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
	RenameAutomationDialog,
} from "@/screens/AutomationActions.tsx";
import { buildAutomationCopy } from "@/screens/AutomationEditor.tsx";
import { automationOutcome, RUN_OUTCOME_LABELS } from "@/screens/AutomationRun.tsx";
import { OwnerCrumb } from "@/shell/BotCrumb.tsx";
import { DirectoryBody, Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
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
	const navigate = useNavigateToOwnerPage();
	const directory = useAutomationDirectory(owner, (automationId) =>
		navigate(owner, { page: "automation", automationId }),
	);
	const selected = selectedAutomationId !== undefined || making;
	return (
		<>
			{/* Keep the filter and scroll position when returning from an automation. */}
			<div className={selected ? "hidden" : "flex min-h-0 min-w-0 flex-1"}>
				<AutomationListView key={resourceProjectId(owner)} {...directory} />
			</div>
			{selected && <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>}
		</>
	);
}

interface RowActions {
	renameAutomation?: (automationId: string, name: string) => Promise<unknown>;
	duplicateAutomation?: (automation: Automation) => Promise<unknown>;
	deleteAutomation?: (automationId: string) => Promise<unknown>;
}

interface AutomationDirectoryProps extends RowActions {
	owner: ResourceOwner;
	automations: readonly ShownAutomation[] | Loading;
	setupFailed?: boolean;
}

/** A copy opens in the same place as a link in this list. */
export function useAutomationDirectory(
	owner: ResourceOwner,
	openCopy: (automationId: string) => void | Promise<void>,
): AutomationDirectoryProps {
	const projectId = resourceProjectId(owner);
	const list = useListedAutomations(owner);
	const { create, update, remove } = useAutomationActions();
	const refreshFeed = useRefreshAutomationFeed();
	const directory: AutomationDirectoryProps = {
		owner,
		automations: list.automations ?? (list.isError ? "failed" : "loading"),
		setupFailed: list.setupFailed,
	};
	if (!resourcePermissions(owner).manageAutomations) return directory;
	return {
		...directory,
		renameAutomation: async (automationId, name) => {
			await update.mutateAsync({ projectId, automationId, json: { name } });
			const feed = list.automations?.find((row) => row.automation.id === automationId)?.chat;
			if (feed) await refreshFeed(feed.id);
		},
		duplicateAutomation: async (automation) => {
			const names = list.automations?.map((row) => row.automation.name) ?? [];
			const { automation: copy } = await create.mutateAsync({
				projectId,
				json: buildAutomationCopy(automation, names),
			});
			await openCopy(copy.id);
		},
		deleteAutomation: (automationId) => remove.mutateAsync({ projectId, automationId }),
	};
}

/** The owner stays visible when there is no room for the breadcrumb. */
export function AutomationListView(directory: AutomationDirectoryProps) {
	const { owner } = directory;
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	return (
		<Page
			title={phone ? `${ownerName(owner)}'s automations` : "Automations"}
			parent={<OwnerCrumb owner={owner} />}
			place={{ kind: "owner", owner }}
		>
			<AutomationDirectory {...directory} />
		</Page>
	);
}

/** Both lists keep their dialogs outside the filtered rows, since a save can remove its own row. */
export function AutomationDirectory({
	owner,
	automations,
	setupFailed,
	besideChat,
	renameAutomation,
	duplicateAutomation,
	deleteAutomation,
}: AutomationDirectoryProps & {
	besideChat?: { onNew: () => void; render: (automationId: string) => ReactElement };
}) {
	const [dialog, setDialog] = useState<RowDialog>();
	const filter = useRef<HTMLDivElement>(null);
	const loaded = typeof automations === "string" ? [] : automations;
	const search = useSearchFilter(loaded, (row) => [row.automation.name]);
	// Keep the alphabetical order from the API even for fuzzy matches.
	const matched = new Set(search.matches);

	function openDialog(action: RowDialog["action"], automation: ShownAutomation["automation"]) {
		setDialog((previous) => ({
			action,
			automation,
			open: true,
			opening: (previous?.opening ?? 0) + 1,
		}));
	}
	function closeDialog() {
		if (!dialog) return;
		setDialog({ ...dialog, open: false });
	}

	useEffect(() => {
		// After a rename or delete the menu button may no longer exist.
		if (!dialog || dialog.open) return;
		const frame = requestAnimationFrame(() => {
			if (document.activeElement === document.body) filter.current?.querySelector("input")?.focus();
		});
		return () => cancelAnimationFrame(frame);
	}, [dialog]);

	const name = ownerName(owner);
	const create =
		resourcePermissions(owner).manageAutomations &&
		automations !== "loading" &&
		(besideChat ? (
			<Button size="sm" onClick={besideChat.onNew}>
				New automation
			</Button>
		) : (
			<OwnerLink
				owner={owner}
				to={{ page: "newAutomation" }}
				className={buttonVariants({ size: "sm" })}
			>
				New automation
			</OwnerLink>
		));
	if (automations.length === 0) {
		return (
			<EmptyState
				title={`No automations for ${name} yet`}
				page="fill"
				icon={<RefreshCcw strokeWidth={1.75} />}
				actions={
					create && (
						<>
							{create}
							{besideChat && <span>Or ask {name} to set one up.</span>}
						</>
					)
				}
			>
				An automation runs on a timetable, or when a webhook or a GitHub event arrives, and posts
				what it did to its own feed.
				{!create && <> Ask someone who manages {name} to set one up.</>}
			</EmptyState>
		);
	}
	return (
		<DirectoryBody>
			<Stack gap={4}>
				<Row justify="between" gap={2} wrap>
					{/* The page or stage already supplies the accessible heading. */}
					<Text aria-hidden size="2xl" weight="semibold">
						Automations
					</Text>
					{create}
				</Row>
				{loaded.length > 0 && (
					<div ref={filter}>
						<FilterField
							label="Filter automations"
							value={search.query}
							onChange={search.setQuery}
						/>
					</div>
				)}
			</Stack>
			{automations === "failed" ? (
				<Alert variant="destructive">
					<CircleAlert />
					<AlertTitle>Couldn't load the automations</AlertTitle>
					<AlertDescription>{API_DID_NOT_ANSWER}</AlertDescription>
				</Alert>
			) : automations === "loading" ? (
				<Empty role="status">
					<EmptyHeader>
						<EmptyMedia variant="icon">
							<Spinner />
						</EmptyMedia>
						<EmptyTitle>Loading automations…</EmptyTitle>
					</EmptyHeader>
				</Empty>
			) : (
				<>
					{setupFailed && (
						<Alert variant="destructive">
							<AlertTitle>Couldn't load automation settings</AlertTitle>
							<AlertDescription>{API_DID_NOT_ANSWER}</AlertDescription>
						</Alert>
					)}
					{search.searching && matched.size === 0 && (
						<Empty role="status">
							<EmptyHeader>
								<EmptyTitle>{noMatchesLabel("automations", search.query)}</EmptyTitle>
							</EmptyHeader>
						</Empty>
					)}
					<ul className={matched.size === 0 ? "hidden" : "flex flex-col gap-1"}>
						{automations.map((row) => (
							<AutomationRow
								key={row.automation.id}
								row={row}
								visible={matched.has(row)}
								render={
									besideChat?.render(row.automation.id) ??
									ownerLink(owner, { page: "automation", automationId: row.automation.id })
								}
								onRename={renameAutomation && (() => openDialog("rename", row.automation))}
								onDelete={deleteAutomation && (() => openDialog("delete", row.automation))}
								duplicateAutomation={duplicateAutomation}
							/>
						))}
					</ul>
				</>
			)}
			{dialog?.action === "rename" && renameAutomation && (
				<RenameAutomationDialog
					key={dialog.opening}
					open={dialog.open}
					name={dialog.automation.name}
					onRename={(name) => renameAutomation(dialog.automation.id, name)}
					onClose={closeDialog}
				/>
			)}
			{dialog?.action === "delete" && deleteAutomation && (
				<DeleteAutomationDialog
					key={dialog.opening}
					name={dialog.automation.name}
					open={dialog.open}
					onOpenChange={(open) => {
						if (!open) closeDialog();
					}}
					onDelete={() => deleteAutomation(dialog.automation.id)}
				/>
			)}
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
	setupFailed: boolean;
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
			setupFailed: definitions.isError && !definitions.data,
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
		setupFailed: false,
	};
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
 * An automation: its name, and whether it runs and when; while it is failing,
 * why. Its name is bolder while a message in its feed that the viewer hasn't
 * read mentions them. The whole row is `render`. Its ⋯ stays a separate
 * keyboard stop, and why its Duplicate failed shows under the row.
 */
function AutomationRow({
	row,
	visible,
	render,
	onRename,
	onDelete,
	duplicateAutomation,
}: Pick<RowActions, "duplicateAutomation"> & {
	row: ShownAutomation;
	visible: boolean;
	render: ReactElement;
	onRename: (() => void) | undefined;
	onDelete: (() => void) | undefined;
}) {
	// Keep an in-flight copy and its error even when the filter hides this row.
	const duplicating = useSaving();
	if (!visible) return null;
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
