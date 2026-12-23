import {
	builtInConnectorFor,
	type Connector,
	type ConnectorAccess,
	type ConnectorToolSetting,
	connectorMarkFor,
	connectorToolWritesOrDeletes,
	TOOL_ACCESS_LABELS,
} from "@sugabots/contracts";
import { projectLinks } from "@sugabots/contracts/project-links";
import { cn } from "cn";
import {
	type FormEvent,
	type MouseEventHandler,
	type ReactNode,
	useId,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import {
	bearerAuthorization,
	useConnectorActions,
	useConnectorWithTools,
} from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { useInstallGitHubApp } from "@/lib/github-connectors.ts";
import { gravatarUrl, memberInitials } from "@/lib/member-avatar.ts";
import { formatCount } from "@/lib/name-list.ts";
import {
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
	useNavigateToOwnerPage,
} from "@/lib/resource-owner.tsx";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import { wordsFromKey } from "@/lib/tool-names.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { Page } from "@/shell/Page.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import {
	SettingsDanger,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert, AlertDescription } from "@/ui/primitives/alert.tsx";
import { Avatar, AvatarFallback, AvatarImage } from "@/ui/primitives/avatar.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow, RowValue } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { StatusMessage } from "@/ui/primitives/status.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { GitHubRepositoriesGroup } from "./GitHubConnect.tsx";
import { AccessToggle } from "./tool-access.tsx";

/*
 * One connector, on a page of its own under its bot or project: who connected it and
 * what keeps it working (signing in again, its secret, a check that it
 * answers), then its tools as two settings, one for those that only read and
 * one for those that make changes, with any tool set apart from its group on
 * a page of its own, and Disconnect at the foot.
 */

/** The docs on fixing a connector whose check failed. */
const TROUBLESHOOTING_URL = `${projectLinks.documentation}/connectors#troubleshooting`;

export function ConnectorPage({
	connector,
	owner,
}: {
	connector: Connector;
	/** The bot or project the connector is of. */
	owner: ResourceOwner;
}) {
	const [showTools, setShowTools] = useState(false);
	const toolsButton = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		if (!showTools) toolsButton.current?.focus({ preventScroll: true });
	}, [showTools]);
	const canManage = resourcePermissions(owner).manageConnectors;
	const projectId = resourceProjectId(owner);
	const actions = useConnectorActions(projectId);
	const detail = useConnectorWithTools(projectId, connector.id);
	const setToolAccess = (toolAccess: Record<string, ConnectorAccess>) =>
		actions.update.mutate({ connectorId: connector.id, json: { toolAccess } });

	const tools = showTools && detail.data;
	return (
		<>
			<Page
				title={connector.name}
				place={{ kind: "owner", owner, under: "connectors" }}
				hidden={Boolean(tools)}
			>
				<ConnectorCard
					connector={connector}
					owner={owner}
					tools={detail}
					toolError={actions.update.error}
					setToolAccess={setToolAccess}
					onOpenTools={(event) => {
						toolsButton.current = event.currentTarget;
						setShowTools(true);
					}}
				/>
			</Page>
			{tools && (
				<Page
					title="Individual tools"
					back={
						<PageBackLink autoFocus label={connector.name} onClick={() => setShowTools(false)} />
					}
				>
					<IndividualTools
						connector={connector}
						tools={tools.tools}
						canManage={canManage}
						setToolAccess={setToolAccess}
						error={actions.update.error}
					/>
				</Page>
			)}
		</>
	);
}

type ToolsQuery = ReturnType<typeof useConnectorWithTools>;

function ConnectorCard({
	connector,
	owner,
	tools,
	toolError,
	setToolAccess,
	onOpenTools,
}: {
	connector: Connector;
	owner: ResourceOwner;
	tools: ToolsQuery;
	toolError: unknown;
	setToolAccess: (toolAccess: Record<string, ConnectorAccess>) => void;
	onOpenTools: MouseEventHandler<HTMLButtonElement>;
}) {
	const buttonSize = useButtonSize();
	const canManage = resourcePermissions(owner).manageConnectors;
	const projectId = resourceProjectId(owner);
	const name = ownerName(owner);
	const actions = useConnectorActions(projectId);
	const installApp = useInstallGitHubApp(projectId);
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const [removing, setRemoving] = useState(false);
	const [replacingSecret, setReplacingSecret] = useState(false);
	const builtIn = builtInConnectorFor(connector.url);
	// A GitHub connector works through its app: it has no address to sign in to or check.
	const isServer = connector.kind !== "github";
	const account = isServer ? connector.signedInAs : (connector.signedInAs ?? connector.connectedBy);
	const error = actions.update.error ?? actions.signIn.error ?? installApp.error;
	const signIn = () => actions.signIn.mutate({ connectorId: connector.id });
	const install = () => installApp.mutate(connector.id);

	async function disconnect() {
		try {
			await actions.remove.mutateAsync({ connectorId: connector.id });
		} catch {
			return;
		}
		setRemoving(false);
		await navigateToOwnerPage(owner, { page: "connectors" }, { replace: true });
	}

	return (
		// Untitled: the page's header names the connector, so its groups head at level 2.
		<SettingsPage
			hero={<ConnectorPageMark connector={connector} />}
			description={
				<Text className="wrap-anywhere">
					{connector.connectedBy ? `Connected by ${connector.connectedBy.name}` : `For ${name}`}
				</Text>
			}
		>
			{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			{canManage && (
				<SettingsGroup label="Access">
					<SettingsRow
						label="Connector on"
						trailing={
							<Switch
								aria-label="Connector on"
								checked={connector.enabled !== false}
								disabled={actions.update.isPending}
								onCheckedChange={(enabled) =>
									actions.update.mutate({ connectorId: connector.id, json: { enabled } })
								}
							/>
						}
					/>
				</SettingsGroup>
			)}
			<SettingsGroup
				label={connector.auth === "oauth" || !isServer ? "Account" : "Connector"}
				note={isServer && <TestConnector connector={connector} projectId={projectId} />}
			>
				{(connector.auth === "oauth" || !isServer) && (
					<SettingsRow
						className="max-sm:flex-col max-sm:items-stretch max-sm:gap-2"
						label={
							connector.signInExpired
								? "Sign-in expired"
								: isServer
									? "Signed in as"
									: "Installed by"
						}
						sub={accountRowNote(connector)}
						trailing={
							<Row gap={3} wrap justify="between" className="min-w-0">
								{connector.signedIn && (
									<Row gap={2} className="min-w-0">
										{account && (
											<Avatar size="sm" aria-hidden>
												<AvatarImage src={account.image ?? gravatarUrl(account.email)} alt="" />
												<AvatarFallback>{memberInitials(account.name)}</AvatarFallback>
											</Avatar>
										)}
										<Text size="sm" tone="muted" className="wrap-anywhere">
											{account?.name ?? "Someone no longer here"}
										</Text>
									</Row>
								)}
								{canManage && (
									<Button
										size={buttonSize}
										type="button"
										variant="outline"
										disabled={isServer ? actions.signIn.isPending : installApp.isPending}
										onClick={isServer ? signIn : install}
									>
										{accountActionLabel(connector)}
									</Button>
								)}
							</Row>
						}
					/>
				)}
				{/* A built-in connector is known by its name; only a server added by URL is told apart by it. */}
				{!builtIn && isServer && (
					<SettingsRow
						label="Address"
						sub={<code className="wrap-anywhere">{connector.url}</code>}
					/>
				)}
				{isServer && connector.auth === "header" && (
					<SettingsRow
						className="wrap-anywhere max-sm:flex-col max-sm:items-stretch max-sm:gap-2"
						label={connector.secretHeader === null ? "Access token" : "Secret"}
						sub={
							connector.secretHeader === null
								? "None yet"
								: `Sent in the ${connector.secretHeader} header`
						}
						trailing={
							canManage &&
							!replacingSecret && (
								<Button
									size={buttonSize}
									type="button"
									variant="outline"
									onClick={() => setReplacingSecret(true)}
								>
									{secretActionLabel(connector)}
								</Button>
							)
						}
					/>
				)}
				{replacingSecret && (
					<SecretForm
						connector={connector}
						projectId={projectId}
						done={() => setReplacingSecret(false)}
					/>
				)}
			</SettingsGroup>
			{connector.kind === "github" && connector.signedIn && (
				<GitHubRepositoriesGroup
					projectId={projectId}
					connectorId={connector.id}
					appSettingsUrl={connector.appSettingsUrl ?? connector.url}
					canManage={canManage}
				/>
			)}
			{Boolean(toolError) && <Alert variant="destructive">{failureMessage(toolError)}</Alert>}
			<ToolSettings
				tools={tools}
				canManage={canManage}
				setToolAccess={setToolAccess}
				onOpenTools={onOpenTools}
			/>
			{canManage && (
				<SettingsDanger
					label={`Disconnect ${connector.name}`}
					description={`${name} loses access straight away.`}
					action="Disconnect"
					onClick={() => setRemoving(true)}
				/>
			)}
			<DeleteDialog
				open={removing}
				onOpenChange={setRemoving}
				title={`Disconnect ${connector.name}?`}
				description={
					connector.kind === "github" ? (
						<>
							{name} can no longer use its tools or its repositories. Its app stays on GitHub until
							you choose{" "}
							<Badge
								variant="link"
								render={
									<a
										href={`${connector.appSettingsUrl ?? connector.url}/advanced`}
										target="_blank"
										rel="noreferrer"
									/>
								}
							>
								Delete GitHub App
							</Badge>{" "}
							in its advanced settings.
						</>
					) : (
						`${name} can no longer use its tools. Connecting it again means signing in or entering its details again.`
					)
				}
				confirmLabel="Disconnect"
				pending={actions.remove.isPending}
				error={actions.remove.error ? failureMessage(actions.remove.error) : undefined}
				onDelete={disconnect}
			/>
		</SettingsPage>
	);
}

/** Keep the full check result and the way to fix a failure beside the test. */
function TestConnector({ connector, projectId }: { connector: Connector; projectId: string }) {
	const { test } = useConnectorActions(projectId);
	const checked = test.variables?.connectorId === connector.id ? test.data : undefined;
	const reachable = checked ? checked.reachable : connector.status === "error" ? false : undefined;
	const failure = checked
		? (checked.error ?? "The server didn't answer.")
		: (connector.lastTestError ?? "The last check failed.");
	return (
		<Row wrap gap={2}>
			<Button
				variant="secondary"
				size="sm"
				disabled={test.isPending}
				onClick={() => test.mutate({ connectorId: connector.id })}
			>
				Test connector
			</Button>
			{test.isPending ? (
				<Text aria-live="polite">Checking…</Text>
			) : test.error ? (
				<Alert variant="destructive">{failureMessage(test.error)}</Alert>
			) : checked?.superseded ? (
				<Text role="status">{checked.error ?? "Test the connector again."}</Text>
			) : reachable === true ? (
				<StatusMessage variant="success">
					{connector.kind === "http"
						? "The address is allowed. A check sends no request to it."
						: "Connector answered"}
				</StatusMessage>
			) : reachable === false ? (
				<Alert variant="destructive" className="wrap-anywhere">
					<AlertDescription>
						{failure}{" "}
						<Badge
							variant="link"
							render={<a href={TROUBLESHOOTING_URL} target="_blank" rel="noreferrer" />}
						>
							How to fix this
						</Badge>
					</AlertDescription>
				</Alert>
			) : null}
		</Row>
	);
}

function accountActionLabel(connector: Connector): string {
	if (connector.kind === "github")
		return connector.signedIn ? "Manage access" : "Install on GitHub";
	if (connector.signedIn) return "Reconnect";
	return connector.signInExpired ? "Sign in again" : "Sign in";
}

/** Why bots can't use the connector yet, while it has no account to work through. */
function accountRowNote(connector: Connector): string | undefined {
	if (connector.signedIn) return undefined;
	if (connector.kind === "github") {
		return "Bots can't use GitHub until the project's app is installed on the account they work on.";
	}
	if (connector.signInExpired) {
		return `${connector.name} refused the last sign-in. Bots can't use it until someone signs in again.`;
	}
	return `Bots can't use ${connector.name} until someone signs in.`;
}

/** What changing a header connector's secret is called: adding one, or replacing the one it has. */
function secretActionLabel(connector: Connector): string {
	if (connector.secretHeader === null) return "Add access token";
	return connector.hasSecret ? "Replace secret" : "Add secret";
}

/** A new secret for a header connector, or its first access token, in a row of its own group. */
function SecretForm({
	connector,
	projectId,
	done,
}: {
	connector: Connector;
	projectId: string;
	done: () => void;
}) {
	const { update } = useConnectorActions(projectId);
	const feedbackId = useId();
	const [secret, setSecret] = useState("");
	const needsToken = connector.secretHeader === null;

	function save(event: FormEvent) {
		event.preventDefault();
		if (!secret || update.isPending) return;
		update.mutate(
			{
				connectorId: connector.id,
				json: needsToken
					? { secretHeader: "Authorization", secret: bearerAuthorization(secret) }
					: { secret },
			},
			{ onSuccess: done },
		);
	}

	return (
		<ListRow variant="message">
			<form onSubmit={save} className="flex flex-col gap-2">
				<Input
					aria-label={`${connector.name} secret`}
					aria-describedby={update.error ? feedbackId : undefined}
					type="password"
					autoComplete="off"
					autoFocus
					value={secret}
					onChange={(event) => {
						if (update.error) update.reset();
						setSecret(event.target.value);
					}}
					placeholder={needsToken ? "Paste the access token" : "Paste the new secret"}
				/>
				{update.error && (
					<Alert variant="destructive" id={feedbackId}>
						{failureMessage(update.error)}
					</Alert>
				)}
				<Row gap={2} justify="end">
					<Button type="button" size="sm" variant="ghost" onClick={done}>
						Cancel
					</Button>
					<Button type="submit" size="sm" disabled={!secret || update.isPending}>
						Save
					</Button>
				</Row>
			</form>
		</ListRow>
	);
}

/** A connector's tools in its two kinds, and what each kind is set to before any tool is set apart. */
interface ToolKind {
	kind: "read" | "change";
	tools: ConnectorToolSetting[];
	/** What most of its tools are set to: the group's setting, which a tool set apart differs from. */
	setting: ConnectorAccess;
}

/** Where a kind's setting starts when its tools are split evenly: reads run, changes ask. */
const KIND_LEANING: Record<ToolKind["kind"], ConnectorAccess> = { read: "allow", change: "ask" };

/** The connector's tools that only read, then those that may make changes, leaving out an empty kind. */
function toolKinds(tools: readonly ConnectorToolSetting[]): ToolKind[] {
	return [
		{ kind: "read" as const, tools: tools.filter((tool) => !connectorToolWritesOrDeletes(tool)) },
		{ kind: "change" as const, tools: tools.filter(connectorToolWritesOrDeletes) },
	].flatMap(({ kind, tools: ofKind }) =>
		ofKind.length === 0
			? []
			: [{ kind, tools: ofKind, setting: findMostCommonAccess(ofKind, kind) }],
	);
}

/** The access most of `tools` have, leaning as the kind does when two are tied. */
function findMostCommonAccess(tools: readonly ConnectorToolSetting[], kind: ToolKind["kind"]) {
	const count = (access: ConnectorAccess) => tools.filter((tool) => tool.access === access).length;
	const leaning = KIND_LEANING[kind];
	return (["allow", "ask", "off"] as const).reduce<ConnectorAccess>(
		(best, access) => (count(access) > count(best) ? access : best),
		leaning,
	);
}

/** The tools of `kinds` set apart from their kind's setting. */
function setApart(kinds: readonly ToolKind[]) {
	return kinds.flatMap(({ tools, setting }) =>
		tools.filter((tool) => tool.access !== setting).map((tool) => ({ tool, setting })),
	);
}

/** How many tools show before the list scrolls inside its card rather than lengthening the page. */
const TOOLS_SHOWN_BEFORE_SCROLLING = 8;

const KIND_WORDS = {
	read: {
		heading: "Tools that read",
		all: (count: number) => `All ${formatCount(count, "read tool", "read tools")}`,
		sub: "Look things up without changing anything",
	},
	change: {
		heading: "Tools that make changes",
		all: (count: number) => `All ${formatCount(count, "change tool", "change tools")}`,
		sub: "Create, edit, delete or send things",
	},
} as const;

/**
 * Each kind's setting, which moves every tool still at it and leaves those set
 * apart as they are, then the way to the tools set apart. The tools are
 * fetched on their own because a server can list hundreds.
 */
function ToolSettings({
	tools,
	canManage,
	setToolAccess,
	onOpenTools,
}: {
	tools: ToolsQuery;
	canManage: boolean;
	setToolAccess: (toolAccess: Record<string, ConnectorAccess>) => void;
	onOpenTools: MouseEventHandler<HTMLButtonElement>;
}) {
	if (tools.isPending) {
		return (
			<Stack role="status" aria-label="Loading tools" gap={3}>
				<Skeleton aria-hidden className="h-24" />
				<Skeleton aria-hidden className="h-24" />
			</Stack>
		);
	}
	if (tools.isError) return <Alert variant="destructive">{failureMessage(tools.error)}</Alert>;
	const kinds = toolKinds(tools.data.tools);
	if (kinds.length === 0) {
		return (
			<SettingsGroup label="Tools">
				<SettingsRow label={<Text tone="muted">No tools found yet</Text>} />
			</SettingsGroup>
		);
	}
	const apart = setApart(kinds).length;
	return (
		<>
			{kinds.map(({ kind, tools: ofKind, setting }) => {
				const words = KIND_WORDS[kind];
				return (
					<SettingsGroup
						key={kind}
						label={words.heading}
						note={kind === "change" ? "Ask sends the call to Approvals before it runs." : undefined}
					>
						<SettingsRow
							className="max-sm:flex-col max-sm:items-stretch max-sm:gap-2"
							label={words.all(ofKind.length)}
							sub={words.sub}
							trailing={
								<AccessToggle
									label={words.heading}
									value={setting}
									canManage={canManage}
									onChange={(access) =>
										setToolAccess(
											Object.fromEntries(
												ofKind
													.filter((tool) => tool.access === setting)
													.map((tool) => [tool.name, access]),
											),
										)
									}
								/>
							}
						/>
					</SettingsGroup>
				);
			})}
			<SettingsGroup>
				<SettingsRow
					label="Individual tools"
					sub={
						canManage
							? "Set one tool differently from its group"
							: "Tools set apart from their group"
					}
					trailing={apart > 0 && <RowValue>{apart} changed</RowValue>}
					chevron
					onClick={onOpenTools}
				/>
			</SettingsGroup>
		</>
	);
}

/**
 * A section of the Individual tools list: its heading, what its tools have in
 * common, and an action beside them, held at the top of the list while its
 * tools scroll under it.
 */
function ToolSection({
	heading,
	description,
	action,
	children,
}: {
	heading: string;
	description: string;
	action?: ReactNode;
	children: ReactNode;
}) {
	const headingId = useId();
	return (
		<section aria-labelledby={headingId}>
			<Surface variant="muted" padding={{ x: 4, y: 3 }} className="sticky top-0 z-10">
				<Row gap={3}>
					<Stack gap={0.5} className="min-w-0 flex-1">
						<Heading level={2} variant="section" id={headingId}>
							{heading}
						</Heading>
						<Text size="xs" tone="muted" className="text-pretty">
							{description}
						</Text>
					</Stack>
					{action}
				</Row>
			</Surface>
			{children}
		</section>
	);
}

/** The connector's mark at the head of its pages. */
function ConnectorPageMark({ connector }: { connector: Connector }) {
	return <ConnectorMark markId={connectorMarkFor(connector)} name={connector.name} size="lg" />;
}

/**
 * Every tool on a page of its own: those set apart from their kind first, each
 * saying what its kind is set to, with the way to put them all back; then the
 * rest by kind. The filter narrows all groups.
 */
function IndividualTools({
	connector,
	tools,
	canManage,
	setToolAccess,
	error,
}: {
	connector: Connector;
	tools: readonly ConnectorToolSetting[];
	canManage: boolean;
	setToolAccess: (toolAccess: Record<string, ConnectorAccess>) => void;
	error: unknown;
}) {
	const buttonSize = useButtonSize();
	const filter = useSearchFilter(tools, (tool) => [tool.name, wordsFromKey(tool.name)]);
	const matched = new Set(filter.matches);
	const matches = (tool: ConnectorToolSetting) => matched.has(tool);
	const kinds = toolKinds(tools);
	const apart = setApart(kinds);
	const shownApart = apart.filter(({ tool }) => matches(tool));
	const scrollable = tools.length > TOOLS_SHOWN_BEFORE_SCROLLING;
	const row = (tool: ConnectorToolSetting, setting: ConnectorAccess, changed: boolean) => (
		<ListRow key={tool.name} className="max-sm:flex-col max-sm:items-stretch max-sm:gap-2">
			<Stack gap={0.5} className="min-w-0 flex-1">
				<Text
					size="sm"
					tone={tool.access === "off" ? "muted" : "foreground"}
					className="wrap-anywhere"
				>
					<code>{tool.name}</code>
				</Text>
				{changed && (
					<Text size="xs" tone="muted">
						Default: {TOOL_ACCESS_LABELS[setting]}
					</Text>
				)}
			</Stack>
			<AccessToggle
				label={tool.name}
				value={tool.access}
				canManage={canManage}
				onChange={(access) => setToolAccess({ [tool.name]: access })}
			/>
		</ListRow>
	);
	const anyShown = shownApart.length > 0 || kinds.some(({ tools: of }) => of.some(matches));

	return (
		<SettingsPage
			hero={<ConnectorPageMark connector={connector} />}
			description={
				<Text className="wrap-anywhere">
					{canManage
						? `Set a tool of ${connector.name} differently from its group.`
						: `See how each ${connector.name} tool can be used.`}
				</Text>
			}
		>
			{Boolean(error) && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			<Surface as="section" aria-label="Tools" variant="card">
				<ListRow variant="field">
					<FilterField
						label="Filter tools"
						placeholder={`Filter ${formatCount(tools.length, "tool", "tools")}`}
						value={filter.query}
						onChange={filter.setQuery}
					/>
				</ListRow>
				{/* Keep the card height stable while filtering a long list. */}
				<section
					aria-label="Tool list"
					tabIndex={scrollable ? 0 : undefined}
					className={cn(
						scrollable && "h-tool-list overflow-y-auto scroll-pt-24 scrollbar-gutter-stable",
						"isolate",
						// Pulling past the top on a phone would open a gap under the filter.
						"max-md:overscroll-none max-md:scrollbar-gutter-auto",
					)}
				>
					{shownApart.length > 0 && (
						<ToolSection
							heading={`Changed (${shownApart.length})`}
							description="Set apart from their group."
							action={
								canManage && (
									<Button
										size={buttonSize}
										type="button"
										variant="outline"
										onClick={() =>
											setToolAccess(
												Object.fromEntries(apart.map(({ tool, setting }) => [tool.name, setting])),
											)
										}
									>
										Reset all
									</Button>
								)
							}
						>
							{shownApart.map(({ tool, setting }) => row(tool, setting, true))}
						</ToolSection>
					)}
					{kinds.map(({ kind, tools: ofKind, setting }) => {
						const shown = ofKind.filter((tool) => tool.access === setting && matches(tool));
						if (shown.length === 0) return null;
						return (
							<ToolSection
								key={kind}
								heading={KIND_WORDS[kind].heading}
								description={`Follow the group's setting, ${TOOL_ACCESS_LABELS[setting]}, until one is set differently.`}
							>
								{shown.map((tool) => row(tool, setting, false))}
							</ToolSection>
						);
					})}
					{!anyShown && (
						<Text
							as="p"
							role="status"
							size="sm"
							tone="muted"
							align="center"
							className="mx-4 my-8 wrap-anywhere"
						>
							{noMatchesLabel("tools", filter.query)}
						</Text>
					)}
				</section>
			</Surface>
		</SettingsPage>
	);
}
