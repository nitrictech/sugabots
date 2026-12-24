import { CircleAlert, RefreshCcw } from "@nitric/suga-icons";
import type { Automation, ListedAutomation, ListedAutomationDefinition } from "@sugabots/contracts";
import { type ReactElement, type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useAutomationActions, useAutomations } from "@/lib/automations.ts";
import { useProjectChats, useRefreshAutomationFeed } from "@/lib/chats.ts";
import { API_DID_NOT_ANSWER, failureMessage } from "@/lib/failure.ts";
import {
	automationBotProblem,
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
import { automationOutcome, RunStatus } from "@/screens/AutomationRun.tsx";
import { useGeneratedSecrets } from "@/screens/AutomationWebhook.tsx";
import { DirectoryGroup, DirectoryPage, DirectoryRow, DirectoryToolbar } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Empty, EmptyHeader, EmptyTitle } from "@/ui/primitives/empty.tsx";
import { ItemMedia } from "@/ui/primitives/item.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { OverflowFade } from "@/ui/primitives/overflow-fade.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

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
			<AutomationListView key={resourceProjectId(owner)} {...directory} hidden={selected} />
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
	secretDialog?: ReactNode;
	owner: ResourceOwner;
	automations: readonly ShownAutomation[] | undefined;
	isError?: boolean;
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
	const generated = useGeneratedSecrets();
	const directory = { owner, ...list, secretDialog: generated.dialog };
	if (!resourcePermissions(owner).manageAutomations) return directory;
	return {
		...directory,
		renameAutomation: async (automationId, name) => {
			await update.mutateAsync({ projectId, automationId, json: { name } });
			const feed = list.automations?.find((row) => row.automation.id === automationId)?.chat;
			if (feed) await refreshFeed(feed.id);
		},
		duplicateAutomation:
			create.isPending || generated.dialog
				? undefined
				: async (automation) => {
						const names = list.automations?.map((row) => row.automation.name) ?? [];
						const { automation: copy, secrets } = await create.mutateAsync({
							projectId,
							json: buildAutomationCopy(automation, names),
						});
						create.reset();
						generated.show(secrets, () => void openCopy(copy.id));
					},
		deleteAutomation: (automationId) => remove.mutateAsync({ projectId, automationId }),
	};
}

/** Explain how automations work before the first one has been created. */
function emptyAutomations(owner: ResourceOwner) {
	const name = ownerName(owner);
	return {
		title: `No automations for ${name} yet`,
		icon: <RefreshCcw />,
		description: (
			<>
				An automation runs on a timetable, or when a webhook or a GitHub event arrives, and posts
				what it did to its own feed.
				{!resourcePermissions(owner).manageAutomations && (
					<> Ask someone who manages {name} to set one up.</>
				)}
			</>
		),
	};
}

/** Keep the dialogs outside the filtered rows. A rename or deletion can remove its own row. */
export function AutomationListView({
	secretDialog,
	owner,
	automations,
	isError,
	setupFailed,
	hidden,
	besideChat,
	renameAutomation,
	duplicateAutomation,
	deleteAutomation,
}: AutomationDirectoryProps & {
	hidden?: boolean;
	besideChat?: { add: ReactNode; render: (automationId: string) => ReactElement };
}) {
	const [dialog, setDialog] = useState<RowDialog>();
	const fallback = useRef<HTMLDivElement>(null);
	const loaded = automations ?? [];
	const loading = !isError && automations === undefined;
	const empty = !isError && automations?.length === 0 && emptyAutomations(owner);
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
		if (!dialog || dialog.open) return;
		// The trigger may have gone away. After the last deletion there is only New automation.
		const frame = requestAnimationFrame(() => {
			if (document.activeElement === document.body) {
				fallback.current?.querySelector<HTMLElement>("input, a, button")?.focus();
			}
		});
		return () => cancelAnimationFrame(frame);
	}, [dialog]);

	const filter = loaded.length > 0 && (
		<div ref={fallback}>
			<FilterField label="Filter automations" value={search.query} onChange={search.setQuery} />
		</div>
	);
	const rows = (
		<>
			{secretDialog}
			{isError && (
				<Alert variant="destructive">
					<CircleAlert />
					<AlertTitle>Couldn't load the automations</AlertTitle>
					<AlertDescription>{API_DID_NOT_ANSWER}</AlertDescription>
				</Alert>
			)}
			{setupFailed && loaded.length > 0 && (
				<Alert variant="destructive">
					<AlertTitle>Couldn't load automation settings</AlertTitle>
					<AlertDescription>{API_DID_NOT_ANSWER}</AlertDescription>
				</Alert>
			)}
			{loaded.length > 0 && search.searching && matched.size === 0 && (
				<Empty role="status">
					<EmptyHeader>
						<EmptyTitle>{noMatchesLabel("automations", search.query)}</EmptyTitle>
					</EmptyHeader>
				</Empty>
			)}
			{loaded.length > 0 && (
				<div hidden={matched.size === 0}>
					<DirectoryGroup>
						{loaded.map((row) => (
							<AutomationRow
								key={row.automation.id}
								row={row}
								botProblem={row.definition && automationBotProblem(owner, row.definition)}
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
					</DirectoryGroup>
				</div>
			)}
		</>
	);

	const wrapEmptyAction = (action: ReactNode) => <div ref={fallback}>{action}</div>;
	return (
		<>
			{besideChat ? (
				<Stack gap={4} className="min-h-0 flex-1 overflow-y-auto">
					{loading ? (
						<Text role="status" align="center" tone="muted" size="sm">
							Loading automations…
						</Text>
					) : empty ? (
						<EmptyState
							title={empty.title}
							icon={empty.icon}
							actions={besideChat.add && wrapEmptyAction(besideChat.add)}
						>
							{empty.description}
						</EmptyState>
					) : (
						<>
							<DirectoryToolbar actions={besideChat.add}>{filter}</DirectoryToolbar>
							{rows}
						</>
					)}
				</Stack>
			) : (
				<DirectoryPage
					hidden={hidden}
					title="Automations"
					place={{ kind: "owner", owner }}
					loading={loading}
					empty={empty}
					toolbar={filter}
					add={
						resourcePermissions(owner).manageAutomations && {
							label: "New automation",
							render: ownerLink(owner, { page: "newAutomation" }),
							wrap: empty ? wrapEmptyAction : undefined,
						}
					}
				>
					{rows}
				</DirectoryPage>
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
		</>
	);
}

/**
 * One of the automations a list shows, with how it is set up, which says when
 * it runs, once that is loaded.
 */
type ShownAutomation = Omit<ListedAutomation, "status"> & {
	/** Missing for an automation whose runs the member may not read. */
	status?: ListedAutomation["status"];
	definition: ListedAutomationDefinition | undefined;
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
	const chats = useProjectChats(fromChats?.defaultProjectId ?? undefined);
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

// A screen reader announces the entire description, even when the row shows only two lines.
const MAX_INSTRUCTION_EXCERPT = 180;

/**
 * A link to an automation and a separate menu for changes. The name is bolder
 * when an unread message in its feed mentions the viewer.
 */
function AutomationRow({
	row,
	botProblem,
	visible,
	render,
	onRename,
	onDelete,
	duplicateAutomation,
}: Pick<RowActions, "duplicateAutomation"> & {
	row: ShownAutomation;
	botProblem: string | undefined;
	visible: boolean;
	render: ReactElement;
	onRename: (() => void) | undefined;
	onDelete: (() => void) | undefined;
}) {
	// Keep an in-flight copy and its error even when the filter hides this row.
	const duplicating = useSaving();
	const instructionsId = useId();
	if (!visible) return null;
	const { definition } = row;
	const actions = definition && (onRename || duplicateAutomation || onDelete) && (
		<AutomationActions
			label={`Automation actions for ${row.automation.name}`}
			onRename={onRename}
			onDelete={onDelete}
		>
			{duplicateAutomation && !definition.unavailableBotName && (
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
	const runProblem =
		outcome === "pausedAfterFailures"
			? "Paused after its runs kept failing"
			: outcome === "on" && lastRun?.state === "failed"
				? "Its last run failed"
				: undefined;
	const why = runProblem && lastRun?.state === "failed" ? lastRun.error : undefined;
	const instructions = definition?.instructions.trim();
	return (
		<DirectoryRow
			render={render}
			aria-describedby={instructions ? instructionsId : undefined}
			icon={
				<ItemMedia variant="icon">
					<Surface variant="muted" padding={2} radius="md" aria-hidden>
						<RefreshCcw />
					</Surface>
				</ItemMedia>
			}
			name={
				row.mentionsYou ? (
					<Text weight="semibold">
						{row.automation.name}
						<span className="sr-only">, mentions you</span>
					</Text>
				) : (
					row.automation.name
				)
			}
			details={
				<>
					{when && <Text className="block">{when}</Text>}
					{instructions && (
						<Text id={instructionsId} aria-hidden>
							<OverflowFade as="span" lines={2}>
								{instructions.length > MAX_INSTRUCTION_EXCERPT
									? `${instructions.slice(0, MAX_INSTRUCTION_EXCERPT).trimEnd()}…`
									: instructions}
							</OverflowFade>
						</Text>
					)}
					{outcome !== "paused" && (botProblem || runProblem) && (
						<Text tone="destructive" className="block">
							{botProblem ?? <SpacedText parts={[runProblem, why]} />}
						</Text>
					)}
				</>
			}
			status={<RunStatus outcome={outcome} />}
			actions={actions}
			error={duplicating.failure === undefined ? undefined : failureMessage(duplicating.failure)}
		/>
	);
}
