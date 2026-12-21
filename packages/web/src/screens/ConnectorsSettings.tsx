import {
	ArrowUpRight,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	CircleCheck,
	Code,
	Globe,
} from "@nitric/suga-icons";
import {
	type Bot,
	type BuiltInConnector,
	builtInConnectorFor,
	builtInConnectors,
	type Connector,
	connectorMarkFor,
	type Project,
	type ProjectBotConnector,
	type UnsavedConnector,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";

import { type FormEvent, Fragment, useId, useLayoutEffect, useRef, useState } from "react";
import {
	bearerAuthorization,
	connectorNeedsAttention,
	usableToolCount,
	useConnectorActions,
	useConnectors,
	useProjectBotConnectors,
	useSetProjectBotConnectorOn,
} from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { useProjectBots } from "@/lib/projects.ts";
import {
	OwnerLink,
	ownerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { DirectoryBody, DirectoryGroup, DirectoryRow, Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import {
	SettingsChoiceRow,
	SettingsControlRow,
	SettingsFieldRow,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow, RowIcon, RowInput, RowTitle, RowValue } from "@/ui/primitives/list-row.tsx";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { StatusBadge } from "@/ui/primitives/status.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

import { GitHubConnectStep } from "./GitHubConnect.tsx";
import { accessSummaryText } from "./tool-access.tsx";

/*
 * The services a project's bots can reach, as one group on its Connectors
 * page, a bot's being its default project's: each with
 * what its tools are set to, Allow, Ask or Off for all of them at once, and
 * whatever it needs (a sign-in, a reconnect) on its line. A row opens the
 * connector's own page: its address, each of its tools, and removing it.
 * Adding one is a page of its own: the app and its sign-in, or any other server
 * or HTTP endpoint by its address. Each tool the server lists starts at its default.
 */

export function ConnectorsSettings({
	owner,
	matchedIds,
}: {
	/** The bot or project whose connectors these are. */
	owner: ResourceOwner;
	matchedIds: ReadonlySet<string>;
}) {
	const canManage = resourcePermissions(owner).manageConnectors;
	const projectId = resourceProjectId(owner);
	const connectors = useConnectors(projectId);
	if (connectors.isPending) {
		return (
			<Text as="p" size="xs" tone="muted" role="status">
				Loading connectors…
			</Text>
		);
	}
	if (connectors.isError) {
		return (
			<Alert variant="destructive">
				<Row gap={2} wrap>
					<Stack gap={0.5} className="min-w-field flex-1 break-words">
						<AlertTitle>Couldn't load connectors</AlertTitle>
						<AlertDescription>{failureMessage(connectors.error)}</AlertDescription>
					</Stack>
					<Button
						variant="outline"
						size="sm"
						disabled={connectors.isFetching}
						onClick={() => void connectors.refetch()}
					>
						{connectors.isFetching ? "Trying again…" : "Try again"}
					</Button>
				</Row>
			</Alert>
		);
	}
	const listed = connectors.data.filter((one) => matchedIds.has(one.id));

	if (connectors.data.length === 0) {
		// A project can still list its bots' connectors below this row.
		return (
			<SettingsGroup label={"project" in owner ? `${ownerName(owner)}'s own` : undefined}>
				<SettingsRow
					label="No connectors yet"
					sub={
						canManage
							? `Let ${whoUsesConnectors(owner)} use GitHub, Linear, Notion and more.`
							: `Ask someone who manages ${ownerName(owner)} to add one.`
					}
				/>
			</SettingsGroup>
		);
	}
	if (listed.length === 0) return null;
	return (
		<DirectoryGroup heading={"project" in owner ? `${ownerName(owner)}'s own` : undefined}>
			{listed.map((one) => (
				<ConnectorRow key={one.id} connector={one} owner={owner} canManage={canManage} />
			))}
		</DirectoryGroup>
	);
}

/** Who uses `owner`'s connectors, as a sentence names them: a bot, or a project's bots. */
function whoUsesConnectors(owner: ResourceOwner): string {
	return "bot" in owner ? ownerName(owner) : `${ownerName(owner)}'s bots`;
}

/**
 * The own connectors of each of a project's bots, which live in the bot and
 * stay off in the project until the workspace's owner or an admin turns each
 * on there: a
 * row for each bot that has any, saying how many are on, which opens in place
 * to list them, each with where it sends data and a switch.
 */
export function ProjectBotsConnectors({
	project,
	matchedIds,
}: {
	project: Project;
	matchedIds: ReadonlySet<string>;
}) {
	const canManage = resourcePermissions({ project }).manageConnectors;
	const bots = useProjectBots(project.id);
	const connectors = useProjectBotConnectors(project.id);
	if (!bots.data || !connectors.data) {
		// A reload that fails once the rows are shown leaves them in place.
		const failed = bots.error ?? connectors.error;
		return failed ? (
			<Alert variant="destructive">{failureMessage(failed)}</Alert>
		) : (
			<Text as="p" size="xs" tone="muted" role="status">
				Loading bot connectors…
			</Text>
		);
	}
	const listed = connectors.data;
	const withConnectors = bots.data.filter((bot) =>
		listed.some((one) => one.botId === bot.id && matchedIds.has(one.id)),
	);
	if (withConnectors.length === 0) return null;
	return (
		<SettingsGroup
			label="Its bots' own"
			note={
				<Text className="break-words">
					A bot's own connectors stay off in {project.name} until the workspace's owner or an admin
					turns them on here. While a connector is on, the bot can send it what it reads in this
					project's chats. If its address changes, it turns off again.
				</Text>
			}
		>
			{withConnectors.map((bot, index) => (
				<Fragment key={bot.id}>
					{index > 0 && <Separator />}
					<BotConnectors
						bot={bot}
						project={project}
						matchedIds={matchedIds}
						connectors={listed.filter((one) => one.botId === bot.id)}
						canManage={canManage}
					/>
				</Fragment>
			))}
		</SettingsGroup>
	);
}

function BotConnectors({
	bot,
	project,
	connectors,
	matchedIds,
	canManage,
}: {
	bot: Bot;
	project: Project;
	connectors: readonly ProjectBotConnector[];
	matchedIds: ReadonlySet<string>;
	canManage: boolean;
}) {
	const setOn = useSetProjectBotConnectorOn(project.id);
	const [open, setOpen] = useState(false);
	const triggerId = useId();
	const listed = connectors.filter((one) => matchedIds.has(one.id));
	const on = connectors.filter((one) => one.on).length;
	return (
		<Collapsible open={open} onOpenChange={setOpen}>
			<Heading level={3} variant="label">
				<SettingsRow
					render={<CollapsibleTrigger id={triggerId} />}
					className="max-sm:gap-2.5"
					icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} />}
					label={bot.name}
					sub={
						<Text weight="normal">
							{on === 0 ? "All off here" : `${on} of ${connectors.length} on here`}
						</Text>
					}
					trailing={
						<>
							<span aria-hidden className="hidden shrink-0 gap-1 sm:flex">
								{listed.slice(0, MARKS_SHOWN).map((one) => (
									<ConnectorMark
										key={one.id}
										markId={connectorMarkFor(one)}
										name={one.name}
										size="md"
									/>
								))}
							</span>
							<Text tone="muted" className="shrink-0">
								{open ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
							</Text>
						</>
					}
				/>
			</Heading>
			<CollapsibleContent render={<section aria-labelledby={triggerId} />}>
				<Separator />
				<Surface variant="muted">
					{listed.map((connector) => (
						<BotConnectorRow
							key={connector.id}
							bot={bot}
							project={project}
							connector={connector}
							canManage={canManage}
							pending={setOn.isPending}
							refusal={
								setOn.error && setOn.variables?.connectorId === connector.id
									? refusalLine(setOn.error, setOn.variables.addressRevision, connector)
									: undefined
							}
							onChange={(on) =>
								setOn.mutate({
									connectorId: connector.id,
									on,
									addressRevision: connector.addressRevision,
								})
							}
						/>
					))}
					{bot.permissions.resources.manageConnectors && (
						<ListRow>
							<OwnerLink
								owner={{ bot }}
								to={{ page: "connectors" }}
								className={buttonVariants({ variant: "outline", className: "max-w-full" })}
							>
								<Text className="truncate">Edit in {bot.name}</Text>
							</OwnerLink>
						</ListRow>
					)}
				</Surface>
			</CollapsibleContent>
		</Collapsible>
	);
}

/**
 * One of a bot's own connectors in the project: where it sends data, and its
 * switch, or whether it is on for someone who can't change it. Why turning it
 * on or off just failed takes the place of its line.
 */
function BotConnectorRow({
	bot,
	project,
	connector,
	canManage,
	pending,
	refusal,
	onChange,
}: {
	bot: Bot;
	project: Project;
	connector: ProjectBotConnector;
	canManage: boolean;
	pending: boolean;
	refusal: string | undefined;
	onChange: (on: boolean) => void;
}) {
	const lineId = useId();
	const line = refusal ?? botConnectorLine(connector, canManage);
	return (
		<SettingsRow
			className="max-sm:gap-2.5"
			icon={<ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="md" />}
			label={connector.name}
			sub={
				line !== undefined && (
					<Text
						id={lineId}
						className="break-words"
						tone={refusal !== undefined || connector.addressChanged ? "destructive" : "muted"}
						role={refusal !== undefined ? "status" : undefined}
					>
						{line}
					</Text>
				)
			}
			trailing={
				canManage ? (
					<Tooltip>
						<TooltipTrigger
							render={
								<Switch
									checked={connector.on}
									disabled={pending}
									aria-label={`${bot.name}'s ${connector.name}`}
									aria-describedby={line !== undefined ? lineId : undefined}
									onCheckedChange={onChange}
								/>
							}
						/>
						<TooltipContent>
							{connector.on
								? `Stop ${bot.name} using ${connector.name} in ${project.name}`
								: `Let ${bot.name} use ${connector.name} in ${project.name}`}
						</TooltipContent>
					</Tooltip>
				) : (
					<RowValue>{connector.on ? "On" : "Off"}</RowValue>
				)
			}
		/>
	);
}

/**
 * What a bot's own connector's line says under its name: whether its address
 * changed since it was turned on here, where it sends data, to those who may
 * see that, and, to those who can't turn it on or off, who can.
 */
function botConnectorLine(connector: ProjectBotConnector, canManage: boolean): string | undefined {
	if (connector.addressChanged) {
		const changed =
			connector.url === null ? "Its address changed" : `Its address changed to ${connector.url}`;
		return canManage
			? `${changed}. Turn it on to use the new address`
			: `${changed}. It's off until the workspace's owner or an admin turns it on again`;
	}
	const sendsTo = connector.url === null ? undefined : `Sends data to ${connector.url}`;
	if (canManage) return sendsTo;
	const whoChanges = "Only the workspace's owner and admins can change this";
	return sendsTo ? `${sendsTo}. ${whoChanges}` : whoChanges;
}

/**
 * Why turning `connector` on or off failed. When its address changed after
 * the revision `triedRevision` was shown, the list is read again; once it
 * has its new address, that is what the line says.
 */
function refusalLine(
	failure: unknown,
	triedRevision: number,
	connector: ProjectBotConnector,
): string {
	const addressChanged = isApiFailure(failure) && failure.error?._tag === "ConnectorAddressChanged";
	if (!addressChanged || connector.addressRevision === triedRevision || connector.url === null)
		return failureMessage(failure);
	return `Its address is now ${connector.url}. Check it, then turn it on again`;
}

/** How many of a bot's connectors its row shows the marks of. */
const MARKS_SHOWN = 4;

/**
 * What a connector's line says under its name: what it needs, or what its
 * tools are set to and who it signs in as.
 */
function connectorLineParts(connector: Connector): readonly string[] {
	if (connector.signInExpired)
		return ["Sign-in expired. Bots can't use it until someone signs in again"];
	if (!connector.signedIn) return ["Not signed in yet"];
	if (connector.status === "error") return [connector.lastTestError ?? "The last check failed"];
	const account = connector.signedInAs ? [`Signed in as ${connector.signedInAs.name}`] : [];
	if (connector.enabled === false) return account;
	return [accessSummaryText(connector.toolCounts) ?? "No tools found yet", ...account];
}

function reconnectLabel(connector: Connector) {
	if (connector.signInExpired) return "Sign in again";
	if (!connector.signedIn) return "Sign in";
	return connector.auth === "oauth" ? "Reconnect" : "Fix";
}

function ConnectorRow({
	connector,
	owner,
	canManage,
}: {
	connector: Connector;
	owner: ResourceOwner;
	canManage: boolean;
}) {
	const actions = useConnectorActions(resourceProjectId(owner));
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const page = { page: "connector", connectorId: connector.id } as const;
	const nameId = useId();
	const failing = connector.signInExpired || (connector.signedIn && connector.status === "error");
	const pending = actions.update.isPending || actions.signIn.isPending;
	const error = actions.update.error ?? actions.signIn.error;
	// A failing secret or address is fixed on the connector's own page.
	const reconnect = () =>
		connector.auth === "oauth"
			? actions.signIn.mutate({ connectorId: connector.id })
			: void navigateToOwnerPage(owner, page);
	const line = error ? [failureMessage(error)] : connectorLineParts(connector);
	const needsAttention = connectorNeedsAttention(connector);
	const enabled = connector.enabled !== false;
	// The tool summary already explains when no tool is available.
	const showStatus = !needsAttention && (!enabled || usableToolCount(connector) > 0);
	const status = enabled ? "On" : "Off";

	if (canManage && needsAttention)
		return (
			<li aria-labelledby={nameId} className="@container min-w-0">
				<ListRow className="relative @max-sm:items-start @max-sm:gap-2.5">
					<ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="sm" />
					<Row gap={2} className="min-w-0 flex-1 @max-sm:flex-col @max-sm:items-stretch">
						{/* The link covers the row and the sign-in button stays independently focusable. */}
						<OwnerLink
							owner={owner}
							to={page}
							aria-label={`${connector.name}, ${line.join(", ")}. Open tools`}
							className="min-w-0 flex-1 after:absolute after:inset-0"
						>
							<Stack gap={0.5} className="break-words text-pretty">
								<RowTitle>
									<Text id={nameId}>{connector.name}</Text>
								</RowTitle>
								{line.map((part) => (
									<Text
										key={part}
										size="xs"
										tone={failing || error ? "destructive" : "muted"}
										role={error ? "status" : undefined}
									>
										{part}
									</Text>
								))}
							</Stack>
						</OwnerLink>

						<div className="relative @max-sm:self-start">
							<Button
								variant="secondary"
								aria-describedby={nameId}
								disabled={pending}
								onClick={reconnect}
							>
								{reconnectLabel(connector)}
							</Button>
						</div>
					</Row>
					<Text tone="muted" className="shrink-0 @max-sm:mt-2">
						<ChevronRight aria-hidden />
					</Text>
				</ListRow>
			</li>
		);
	return (
		<DirectoryRow
			render={ownerLink(owner, page)}
			aria-label={`${[connector.name, ...line, showStatus && status].filter(Boolean).join(", ")}. Open tools`}
			icon={
				<ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="tile" />
			}
			name={connector.name}
			details={
				line.length > 0 && (
					<Text tone={failing || error ? "destructive" : "muted"}>
						<SpacedText parts={line} />
					</Text>
				)
			}
			status={showStatus && <StatusBadge tone={enabled ? "working" : "off"}>{status}</StatusBadge>}
		/>
	);
}
const signInMethodNote: Record<SignInMethod, string> = {
	token: "Paste the access token or API key the server gave you.",
	oauth: "Bots will use the server with the account you sign in with.",
	header: "The secret is sent in this header exactly as you type it.",
};

type Choice = BuiltInConnector | "custom" | "http" | "github";

/**
 * Adding a connector to `owner`, as a page under its Connectors: which one,
 * then what it needs, titled by the step it is on.
 */
export function NewConnector({ owner }: { owner: ResourceOwner }) {
	const projectId = resourceProjectId(owner);
	const connectors = useConnectors(projectId);
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const [choice, setChoice] = useState<Choice>();
	const opener = useRef<HTMLButtonElement>(null);
	const back = () => setChoice(undefined);
	useLayoutEffect(() => {
		if (!choice) opener.current?.focus({ preventScroll: true });
	}, [choice]);
	const listed = connectors.data ?? [];
	const taken = new Set(listed.map((one) => builtInConnectorFor(one.url)?.id));
	const canManage = resourcePermissions(owner).manageConnectors;
	return (
		<>
			<Page
				title="Add connector"
				place={{ kind: "owner", owner, under: "connectors" }}
				hidden={canManage && choice !== undefined}
			>
				<DirectoryBody>
					{!canManage ? (
						<EmptyState title="No connector can be added here">
							Only members who manage {ownerName(owner)} can add one.
						</EmptyState>
					) : (
						!connectors.isPending && (
							<BuiltInConnectorList
								available={builtInConnectors.filter((builtIn) => !taken.has(builtIn.id))}
								offersGitHub={!listed.some((one) => one.kind === "github")}
								onChoose={(choice, button) => {
									opener.current = button;
									setChoice(choice);
								}}
							/>
						)
					)}
				</DirectoryBody>
			</Page>
			{canManage &&
				choice &&
				(choice === "github" ? (
					<GitHubConnectStep projectId={projectId} onBack={back} />
				) : choice === "custom" || choice === "http" ? (
					<ByUrlStep
						projectId={projectId}
						kind={choice === "http" ? "http" : "mcp"}
						onBack={back}
						done={() => void navigateToOwnerPage(owner, { page: "connectors" }, { replace: true })}
					/>
				) : (
					<BuiltInConnectorStep owner={owner} builtIn={choice} onBack={back} />
				))}
		</>
	);
}

/** GitHub as the list of built-in connectors shows it, beside the hosted MCP servers; it connects through a GitHub app of the project's own. */
const GITHUB_APP = {
	choice: "github",
	id: "github",
	name: "GitHub",
	description: "Repositories, issues and pull requests",
} as const;

function BuiltInConnectorList({
	available,
	offersGitHub,
	onChoose,
}: {
	available: readonly BuiltInConnector[];
	offersGitHub: boolean;
	onChoose: (choice: Choice, button: HTMLButtonElement) => void;
}) {
	const choices = [
		...(offersGitHub ? [GITHUB_APP] : []),
		...available.map((builtIn) => ({ ...builtIn, choice: builtIn })),
	];
	const { query, setQuery, searching, matches } = useSearchFilter(choices, (offered) => [
		offered.name,
		offered.description,
	]);
	return (
		<>
			<FilterField label="Filter connectors" value={query} onChange={setQuery} />
			{matches.length > 0 && (
				<SettingsGroup label="Built in">
					{matches.map((offered) => (
						<SettingsRow
							key={offered.id}
							icon={<ConnectorMark markId={offered.id} name={offered.name} size="tile" />}
							label={offered.name}
							sub={offered.description}
							chevron
							onClick={(event) => onChoose(offered.choice, event.currentTarget)}
						/>
					))}
				</SettingsGroup>
			)}
			{matches.length === 0 && searching && (
				<p className="m-0 px-1 text-muted-foreground text-xs">
					{noMatchesLabel("connectors", query)}
				</p>
			)}
			<SettingsGroup label="Custom">
				<SettingsRow
					icon={
						<RowIcon size="lg">
							<Code />
						</RowIcon>
					}
					label="Connect by URL"
					sub="A service's tools, from the MCP server address it gives you"
					chevron
					onClick={(event) => onChoose("custom", event.currentTarget)}
				/>
				<SettingsRow
					icon={
						<RowIcon size="lg">
							<Globe />
						</RowIcon>
					}
					label="HTTP endpoint"
					sub="Any web API, by its base address"
					chevron
					onClick={(event) => onChoose("http", event.currentTarget)}
				/>
			</SettingsGroup>
		</>
	);
}

/**
 * A built-in connector: what it is. Connecting makes it and leaves for its sign-in,
 * which brings the browser back to these connectors.
 */
function BuiltInConnectorStep({
	owner,
	builtIn,
	onBack,
}: {
	owner: ResourceOwner;
	builtIn: BuiltInConnector;
	onBack: () => void;
}) {
	const actions = useConnectorActions(resourceProjectId(owner));

	function submit(event: FormEvent) {
		event.preventDefault();
		actions.connect.mutate({ name: builtIn.name, url: builtIn.url });
	}

	return (
		<Page
			title={builtIn.name}
			back={
				<PageBackLink
					autoFocus
					label="Add connector"
					onClick={onBack}
					disabled={actions.connect.isPending}
				/>
			}
		>
			<SettingsPage>
				<form onSubmit={submit} className={STEP_FORM}>
					<SettingsGroup
						note={`${whoUsesConnectors(owner)} will use ${builtIn.name} with the account you sign in with.`}
					>
						<SettingsRow
							icon={<ConnectorMark markId={builtIn.id} name={builtIn.name} size="tile" />}
							label={builtIn.name}
							sub={builtIn.description}
							trailing={
								<Button type="submit" size="sm" disabled={actions.connect.isPending}>
									Connect {builtIn.name}
									<ArrowUpRight data-icon="inline-end" aria-hidden />
								</Button>
							}
						/>
					</SettingsGroup>
					{actions.connect.error && (
						<Alert variant="destructive">{failureMessage(actions.connect.error)}</Alert>
					)}
				</form>
			</SettingsPage>
		</Page>
	);
}

/** A step's fields, then its actions, as on any settings page. */
const STEP_FORM = "flex flex-col gap-4";
const STEP_ACTIONS = "flex justify-end gap-2";

type SignInMethod = "token" | "oauth" | "header";

const signInMethodOptions: { value: SignInMethod; label: string }[] = [
	{ value: "token", label: "Token" },
	{ value: "oauth", label: "Sign in" },
	{ value: "header", label: "Header" },
];

/**
 * ByUrlStep adds any other MCP server by its address, signing in with an access
 * token, the server's own OAuth sign-in, or a secret in a custom header. An
 * HTTP endpoint takes a token or a header, or neither, and has nothing to
 * test before it is added: its check sends no request.
 */
function ByUrlStep({
	projectId,
	kind,
	onBack,
	done,
}: {
	projectId: string;
	kind: "mcp" | "http";
	onBack: () => void;
	done: () => void;
}) {
	const isEndpoint = kind === "http";
	const urlId = useId();
	const actions = useConnectorActions(projectId);
	const [name, setName] = useState("");
	const [url, setUrl] = useState("");
	const [method, setMethod] = useState<SignInMethod>("token");
	const [secretHeader, setSecretHeader] = useState("");
	const [secret, setSecret] = useState("");
	// What the last Test or Add found. Changing how to reach the server makes it out of date.
	const [outcome, setOutcome] = useState<{ ok: true } | { ok: false; message: string }>();
	const clearingOutcome =
		<T,>(set: (value: T) => void) =>
		(value: T) => {
			set(value);
			setOutcome(undefined);
		};
	const ready = name.trim() !== "" && url.trim() !== "";
	const pending = actions.create.isPending || actions.connect.isPending;
	const server: UnsavedConnector =
		method === "token"
			? {
					url,
					...(secret.trim()
						? { secretHeader: "Authorization", secret: bearerAuthorization(secret) }
						: {}),
				}
			: { url, ...(secretHeader ? { secretHeader } : {}), ...(secret ? { secret } : {}) };

	async function test() {
		try {
			const tested = await actions.testUnsaved.mutateAsync(server);
			setOutcome(
				tested.reachable
					? { ok: true }
					: { ok: false, message: tested.error ?? "The server didn't answer." },
			);
		} catch (failure) {
			setOutcome({ ok: false, message: failureMessage(failure) });
		}
	}

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!ready) return;
		try {
			if (method === "oauth") {
				await actions.connect.mutateAsync({ name, url });
				return;
			}
			await actions.create.mutateAsync({ kind, name, ...server });
		} catch (failure) {
			setOutcome({ ok: false, message: failureMessage(failure) });
			return;
		}
		done();
	}

	return (
		<Page
			title={isEndpoint ? "HTTP endpoint" : "Connect by URL"}
			back={<PageBackLink autoFocus label="Add connector" onClick={onBack} disabled={pending} />}
		>
			<SettingsPage>
				<form onSubmit={submit} className={STEP_FORM}>
					<SettingsGroup
						note={
							isEndpoint
								? "Bots can send GET, POST, PUT, PATCH and DELETE requests to paths under this address. They never see the secret."
								: undefined
						}
					>
						<SettingsFieldRow
							label="Name"
							value={name}
							onChange={setName}
							placeholder="e.g. Team wiki"
						/>
						<SettingsControlRow label="Server URL" htmlFor={urlId} stackOnPhone>
							<RowInput
								id={urlId}
								inputMode="url"
								autoComplete="off"
								mono
								value={url}
								onChange={(event) => clearingOutcome(setUrl)(event.target.value)}
								placeholder={isEndpoint ? "https://example.com/v1" : "https://example.com/mcp"}
							/>
						</SettingsControlRow>
					</SettingsGroup>
					<SettingsGroup note={signInMethodNote[method]}>
						<SettingsChoiceRow
							label="Sign-in method"
							value={method}
							onChange={clearingOutcome(setMethod)}
							options={
								isEndpoint
									? signInMethodOptions.filter((option) => option.value !== "oauth")
									: signInMethodOptions
							}
						/>
						{method === "token" && (
							<SettingsFieldRow
								label="Access token"
								value={secret}
								onChange={clearingOutcome(setSecret)}
								placeholder="Optional"
								mono
								secret
							/>
						)}
						{method === "header" && (
							<>
								<SettingsFieldRow
									label="Header name"
									value={secretHeader}
									onChange={clearingOutcome(setSecretHeader)}
									placeholder="X-API-Key"
									mono
								/>
								<SettingsFieldRow
									label="Secret"
									value={secret}
									onChange={clearingOutcome(setSecret)}
									placeholder="Optional"
									mono
									secret
								/>
							</>
						)}
					</SettingsGroup>
					{outcome &&
						(outcome.ok ? (
							<Alert role="status">
								<CircleCheck aria-hidden />
								Connector answered
							</Alert>
						) : (
							<Alert variant="destructive">{outcome.message}</Alert>
						))}
					<div className={STEP_ACTIONS}>
						{method !== "oauth" && !isEndpoint && (
							<Button
								type="button"
								variant="secondary"
								disabled={url.trim() === "" || actions.testUnsaved.isPending}
								onClick={() => void test()}
							>
								{actions.testUnsaved.isPending ? "Testing…" : "Test"}
							</Button>
						)}
						<Button type="submit" disabled={!ready || pending}>
							{method === "oauth" ? "Sign in" : "Add"}
						</Button>
					</div>
				</form>
			</SettingsPage>
		</Page>
	);
}
