import { Accordion } from "@base-ui/react/accordion";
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
import { cn } from "cn";
import {
	ArrowUpRight,
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	CircleCheck,
	Code,
	Globe,
	Wrench,
} from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import {
	bearerAuthorization,
	connectorNeedsAttention,
	useConnectorActions,
	useConnectors,
	useProjectBotConnectors,
	useSetProjectBotConnectorOn,
} from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { useProjectBots } from "@/lib/projects.ts";
import {
	OwnerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import { Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import {
	SettingsFieldRow,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Tip } from "@/ui/patterns/tip.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { RowIcon, RowValue } from "@/ui/primitives/list-row.tsx";
import { SegmentedControl } from "@/ui/primitives/segmented-control.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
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
}: {
	/** The bot or project whose connectors these are. */
	owner: ResourceOwner;
}) {
	const canManage = resourcePermissions(owner).manageConnectors;
	const projectId = resourceProjectId(owner);
	const connectors = useConnectors(projectId);
	if (connectors.isPending) return null;
	if (connectors.isError) {
		return (
			<div className="flex flex-col items-start gap-2">
				<Alert variant="destructive">
					Couldn't load connectors. {failureMessage(connectors.error)}
				</Alert>
				<Button
					variant="secondary"
					size="sm"
					disabled={connectors.isFetching}
					onClick={() => void connectors.refetch()}
				>
					{connectors.isFetching ? "Trying again…" : "Try again"}
				</Button>
			</div>
		);
	}
	const listed = connectors.data;

	if (listed.length === 0) {
		// A row rather than NoConnectors, which fills the page: its bots' own may be listed below.
		return (
			<SettingsGroup
				label={"project" in owner ? `${ownerName(owner)}'s own` : undefined}
				headingLevel={2}
			>
				<SettingsRow
					label="No connectors yet"
					sub={
						canManage
							? `Let ${whoUsesConnectors(owner)} use GitHub, Linear, Notion and more.`
							: `Ask someone who manages ${ownerName(owner)} to add one.`
					}
					trailing={canManage && <AddConnectorLink owner={owner} />}
				/>
			</SettingsGroup>
		);
	}
	return (
		<SettingsGroup
			label={"project" in owner ? `${ownerName(owner)}'s own` : undefined}
			headingLevel={2}
			note="Bots use the credentials saved for each connector. Open a connector to choose what its tools can do."
		>
			{listed.map((one) => (
				<ConnectorRow key={one.id} connector={one} owner={owner} canManage={canManage} />
			))}
		</SettingsGroup>
	);
}

/** What a connector is and a link to add one, where a bot or project has none. */
export function NoConnectors({ owner }: { owner: ResourceOwner }) {
	const canManage = resourcePermissions(owner).manageConnectors;
	return (
		<EmptyState
			title={`No connectors for ${ownerName(owner)} yet`}
			page="fill"
			icon={<Wrench strokeWidth={1.75} />}
			actions={canManage && <AddConnectorLink owner={owner} />}
		>
			A connector lets bots use another service, such as GitHub, Linear or Notion, with the access
			you sign in with.
			{!canManage && <> Ask someone who manages {ownerName(owner)} to add one.</>}
		</EmptyState>
	);
}

/** Who uses `owner`'s connectors, as a sentence names them: a bot, or a project's bots. */
function whoUsesConnectors(owner: ResourceOwner): string {
	return "bot" in owner ? ownerName(owner) : `${ownerName(owner)}'s bots`;
}

function AddConnectorLink({ owner }: { owner: ResourceOwner }) {
	return (
		<OwnerLink
			owner={owner}
			to={{ page: "newConnector" }}
			className={buttonVariants({ size: "sm" })}
		>
			Add connector
		</OwnerLink>
	);
}

/**
 * The own connectors of each of a project's bots, which live in the bot and
 * stay off in the project until the workspace's owner or an admin turns each
 * on there: a
 * row for each bot that has any, saying how many are on, which opens in place
 * to list them, each with where it sends data and a switch.
 */
export function ProjectBotsConnectors({ project }: { project: Project }) {
	const canManage = resourcePermissions({ project }).manageConnectors;
	const bots = useProjectBots(project.id);
	const connectors = useProjectBotConnectors(project.id);
	if (!bots.data || !connectors.data) {
		// A reload that fails once the rows are shown leaves them in place.
		const failed = bots.error ?? connectors.error;
		return failed ? <Alert variant="destructive">{failureMessage(failed)}</Alert> : null;
	}
	const listed = connectors.data;
	const withConnectors = bots.data.filter((bot) => listed.some((one) => one.botId === bot.id));
	if (withConnectors.length === 0) return null;
	return (
		<SettingsGroup
			label="Its bots' own"
			headingLevel={2}
			note={`These stay off in ${project.name} until an admin turns them on. While one is on, its bot can send it what it reads in ${project.name}'s chats.`}
		>
			<Accordion.Root multiple>
				{withConnectors.map((bot) => (
					<BotConnectors
						key={bot.id}
						bot={bot}
						project={project}
						connectors={listed.filter((one) => one.botId === bot.id)}
						canManage={canManage}
					/>
				))}
			</Accordion.Root>
		</SettingsGroup>
	);
}

function BotConnectors({
	bot,
	project,
	connectors,
	canManage,
}: {
	bot: Bot;
	project: Project;
	connectors: readonly ProjectBotConnector[];
	canManage: boolean;
}) {
	const setOn = useSetProjectBotConnectorOn(project.id);
	const on = connectors.filter((one) => one.on).length;
	return (
		<Accordion.Item className="border-border border-b last:border-b-0">
			<Accordion.Header className="m-0">
				<SettingsRow
					render={<Accordion.Trigger className="group/bot-connectors" />}
					className="border-b-0"
					icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={34} />}
					label={bot.name}
					sub={on === 0 ? "All off here" : `${on} of ${connectors.length} on here`}
					trailing={
						<>
							<span aria-hidden className="flex shrink-0 gap-1">
								{connectors.slice(0, MARKS_SHOWN).map((one) => (
									<ConnectorMark
										key={one.id}
										markId={connectorMarkFor(one)}
										name={one.name}
										size="md"
									/>
								))}
							</span>
							<ChevronDown
								aria-hidden
								size={14}
								strokeWidth={2}
								className="shrink-0 text-muted-foreground transition-transform group-data-panel-open/bot-connectors:rotate-180"
							/>
						</>
					}
				/>
			</Accordion.Header>
			<Accordion.Panel className="h-(--accordion-panel-height) overflow-hidden transition-height duration-200 ease-out data-ending-style:h-0 data-starting-style:h-0 motion-reduce:transition-none">
				<div className="flex flex-col gap-1 pr-4 pb-3 pl-16">
					{connectors.map((connector) => (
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
						<OwnerLink
							owner={{ bot }}
							to={{ page: "connectors" }}
							className={cn(
								buttonVariants({ size: "sm", variant: "secondary" }),
								"mt-1.5 self-start",
							)}
						>
							Edit in {bot.name}
						</OwnerLink>
					)}
				</div>
			</Accordion.Panel>
		</Accordion.Item>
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
		<div className="flex min-w-0 items-center gap-3 py-1.5">
			<ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="md" />
			<span className="flex min-w-0 flex-1 flex-col leading-snug">
				<span className="truncate text-sm text-foreground">{connector.name}</span>
				{line !== undefined && (
					<span
						id={lineId}
						className={cn(
							"text-pretty text-xs",
							refusal !== undefined || connector.addressChanged
								? "text-destructive"
								: "text-muted-foreground",
						)}
					>
						{line}
					</span>
				)}
			</span>
			{canManage ? (
				<Tip
					label={
						connector.on
							? `Stop ${bot.name} using ${connector.name} in ${project.name}`
							: `Let ${bot.name} use ${connector.name} in ${project.name}`
					}
					side="top"
				>
					<Switch
						checked={connector.on}
						disabled={pending}
						aria-label={`${bot.name}'s ${connector.name}`}
						aria-describedby={line !== undefined ? lineId : undefined}
						onCheckedChange={onChange}
					/>
				</Tip>
			) : (
				<RowValue>{connector.on ? "On" : "Off"}</RowValue>
			)}
		</div>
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
	const access = accessSummaryText(connector.toolCounts) ?? "No tools found yet";
	return connector.signedInAs ? [access, `Signed in as ${connector.signedInAs.name}`] : [access];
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
	const needsSignIn = !connector.signedIn;
	const failing = connector.signInExpired || (connector.signedIn && connector.status === "error");
	const pending = actions.update.isPending || actions.signIn.isPending;
	const error = actions.update.error ?? actions.signIn.error;
	// A failing secret or address is fixed on the connector's own page.
	const reconnect = () =>
		connector.auth === "oauth"
			? actions.signIn.mutate({ connectorId: connector.id })
			: void navigateToOwnerPage(owner, page);
	const line = error ? [failureMessage(error)] : connectorLineParts(connector);

	return (
		<article
			aria-label={connector.name}
			className="relative flex min-h-14 items-center gap-3.5 border-border border-b px-4 py-3 transition-colors last:border-b-0 hover:bg-muted/50 active:bg-accent"
		>
			{/* Its link covers the whole row; the controls sit above it. */}
			<OwnerLink
				owner={owner}
				to={page}
				aria-label={`${connector.name}, ${line.join(", ")}. Open tools`}
				className="focus-ring flex min-w-0 flex-1 items-center gap-3.5 rounded-lg text-left after:absolute after:inset-0"
			>
				<ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="tile" />
				<span className="flex min-w-0 flex-1 flex-col gap-0.5 leading-snug">
					<span className="truncate text-sm text-foreground">{connector.name}</span>
					<span
						className={cn(
							"text-pretty text-xs",
							failing || error ? "line-clamp-2 text-destructive" : "text-muted-foreground",
						)}
					>
						<SpacedText parts={line} />
					</span>
				</span>
			</OwnerLink>
			<span className="relative ml-auto flex shrink-0 items-center gap-2">
				{canManage && connectorNeedsAttention(connector) && (
					<Button size="sm" variant="secondary" disabled={pending} onClick={reconnect}>
						{connector.signInExpired
							? "Sign in again"
							: needsSignIn
								? "Sign in"
								: connector.auth === "oauth"
									? "Reconnect"
									: "Fix"}
					</Button>
				)}
			</span>
			<ChevronRight
				aria-hidden
				size={14}
				strokeWidth={2}
				className="shrink-0 text-muted-foreground"
			/>
		</article>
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
	const back = () => setChoice(undefined);
	const listed = connectors.data ?? [];
	const taken = new Set(listed.map((one) => builtInConnectorFor(one.url)?.id));
	const title =
		choice === undefined
			? "Add a connector"
			: choice === "github"
				? "GitHub"
				: choice === "custom"
					? "Connect by URL"
					: choice === "http"
						? "HTTP endpoint"
						: choice.name;
	return (
		<Page
			title={title}
			parent={<OwnerPageCrumb owner={owner} page="connectors" />}
			place={{ kind: "owner", owner }}
		>
			<SettingsPage>
				{!resourcePermissions(owner).manageConnectors ? (
					<EmptyState title="No connector can be added here">
						Only members who manage {ownerName(owner)} can add one.
					</EmptyState>
				) : connectors.isPending ? null : choice === "github" ? (
					<GitHubConnectStep projectId={projectId} onBack={back} />
				) : choice === "custom" || choice === "http" ? (
					<ByUrlStep
						projectId={projectId}
						kind={choice === "http" ? "http" : "mcp"}
						onBack={back}
						done={() => void navigateToOwnerPage(owner, { page: "connectors" }, { replace: true })}
					/>
				) : choice ? (
					<BuiltInConnectorStep owner={owner} builtIn={choice} onBack={back} />
				) : (
					<BuiltInConnectorList
						available={builtInConnectors.filter((builtIn) => !taken.has(builtIn.id))}
						offersGitHub={!listed.some((one) => one.kind === "github")}
						onChoose={setChoice}
					/>
				)}
			</SettingsPage>
		</Page>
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
	onChoose: (choice: Choice) => void;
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
				<SettingsGroup label="Built in" headingLevel={2}>
					{matches.map((offered) => (
						<SettingsRow
							key={offered.id}
							icon={<ConnectorMark markId={offered.id} name={offered.name} size="tile" />}
							label={offered.name}
							sub={offered.description}
							chevron
							onClick={() => onChoose(offered.choice)}
						/>
					))}
				</SettingsGroup>
			)}
			{matches.length === 0 && searching && (
				<p className="m-0 px-1 text-muted-foreground text-xs">
					{noMatchesLabel("connectors", query)}
				</p>
			)}
			<SettingsGroup label="Custom" headingLevel={2}>
				<SettingsRow
					icon={
						<RowIcon size="lg">
							<Code size={15} strokeWidth={2.2} />
						</RowIcon>
					}
					label="Connect by URL"
					sub="A service's tools, from the MCP server address it gives you"
					chevron
					onClick={() => onChoose("custom")}
				/>
				<SettingsRow
					icon={
						<RowIcon size="lg">
							<Globe size={15} strokeWidth={2.2} />
						</RowIcon>
					}
					label="HTTP endpoint"
					sub="Any web API, by its base address"
					chevron
					onClick={() => onChoose("http")}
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
		<>
			<Button
				variant="ghost"
				size="sm"
				className="self-start"
				onClick={onBack}
				disabled={actions.connect.isPending}
			>
				<ChevronLeft data-icon="inline-start" aria-hidden />
				Back
			</Button>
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
		</>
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
		<>
			<Button variant="ghost" size="sm" className="self-start" onClick={onBack} disabled={pending}>
				<ChevronLeft data-icon="inline-start" aria-hidden />
				Back
			</Button>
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
					<SettingsFieldRow
						label="Server URL"
						value={url}
						onChange={clearingOutcome(setUrl)}
						placeholder={isEndpoint ? "https://api.example.com/v1" : "https://mcp.example.com/mcp"}
						mono
					/>
				</SettingsGroup>
				<SettingsGroup note={signInMethodNote[method]}>
					<SettingsRow
						label="Sign in with"
						trailing={
							<SegmentedControl
								aria-label="How to sign in to the server"
								value={method}
								onValueChange={clearingOutcome(setMethod)}
								options={
									isEndpoint
										? signInMethodOptions.filter((option) => option.value !== "oauth")
										: signInMethodOptions
								}
							/>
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
		</>
	);
}
