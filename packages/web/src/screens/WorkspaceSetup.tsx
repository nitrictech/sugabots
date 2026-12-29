import { Check, X } from "@nitric/suga-icons";
import {
	BOT_NAME_MAX_LENGTH,
	type Bot,
	type BuiltInProviderId,
	builtInSignInService,
	effectiveCapabilities,
	type ModelProvider,
	newWorkspaceInvitationSchema,
	type ProviderModel,
	providerBuiltIn,
	providerIsReady,
	providerLacksCredential,
	slugify,
	WORKSPACE_NAME_MAX_LENGTH,
	type Workspace,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Navigate, useBlocker, useNavigate } from "@tanstack/react-router";
import { cn } from "cn";
import { Schema } from "effect";
import {
	type FormEvent,
	type ReactNode,
	type RefObject,
	useEffect,
	useId,
	useRef,
	useState,
} from "react";
import { ownAssistants, useBots, useCreateBot, useModels } from "@/lib/bots.ts";
import { useStartInterview } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { chooseModelLogo } from "@/lib/model-logo.ts";
import { modelName, useModelProviders, useProviderActions } from "@/lib/model-providers.ts";
import { searchModels } from "@/lib/model-search.ts";
import { formatCount } from "@/lib/name-list.ts";
import { MODEL_SEARCH_THRESHOLD } from "@/lib/screen-limits.ts";
import { noMatchesLabel } from "@/lib/search-filter.ts";
import type { Session } from "@/lib/session.ts";
import {
	chooseWorkspace,
	type InvitationFailure,
	sendInvitations,
	useCreateWorkspace,
	useSendInvitation,
	useUpdateWorkspace,
	useWorkspace,
	useWorkspaceStanding,
} from "@/lib/workspace.ts";
import {
	useChooseFirstModel,
	useCompleteWorkspaceSetup,
	useListFirstProviderModels,
} from "@/lib/workspace-setup.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { LoadFailure } from "@/shell/LoadFailure.tsx";
import { type Avatar, AvatarStep, BOT_VISIBILITY_OPTIONS, type Part } from "@/shell/NewBot.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { Splash } from "@/shell/Splash.tsx";
import { ChoiceCards } from "@/ui/patterns/choice-cards.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert, AlertDescription } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { PageBackLink } from "@/ui/primitives/page-actions.tsx";
import { Stepper } from "@/ui/primitives/stepper.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { AuthHeading } from "./AuthLayout.tsx";
import { AddProviderDialog } from "./ModelsSettings.tsx";
import { ProviderTile } from "./ProviderSettings.tsx";
import { ProviderSignInRow } from "./ProviderSignIn.tsx";

/*
 * Setting up a workspace: name it, connect a model, make the first bot, invite
 * members, then meet the bot. Signing in comes before, on the sign-in page, which
 * is the welcome. The creator chooses who will be able to use the first bot.
 */

type Step = "workspace" | "model" | "bot" | "invite" | "ready";

/** The greeting follows the four setup steps. */
const counted: readonly Step[] = ["workspace", "model", "bot", "invite"];

interface WorkspaceSetupProps {
	session: Session;
	/** The workspace being set up, once the first step has made it. */
	workspace: Workspace | undefined;
	/**
	 * Hears the address the first step is about to save the workspace at,
	 * before it saves, so a reload while it saves comes back to the same
	 * workspace; and the address it keeps if saving fails.
	 */
	onAddress: (slug: string | undefined) => void;
	/** Leaves setup. Without it there is nowhere to go back to. */
	onCancel?: () => void;
}

/**
 * The steps read the chosen workspace, so the one being set up is chosen
 * before they show: once each time it changes, as on making it or after a
 * reload. Choosing it no more often than that lets Cancel choose another on
 * the way out.
 */
export function WorkspaceSetup(props: WorkspaceSetupProps) {
	const chosen = useWorkspace().workspace;
	const workspaceId = props.workspace?.id;

	useEffect(() => {
		if (workspaceId) chooseWorkspace(workspaceId);
	}, [workspaceId]);

	if (workspaceId && chosen?.id !== workspaceId) return <Splash />;
	return <WorkspaceSetupSteps {...props} />;
}

function WorkspaceSetupSteps({ session, workspace, onAddress, onCancel }: WorkspaceSetupProps) {
	const cancelling = useRef(false);
	const standing = useWorkspaceStanding();
	const models = useModels({ enabled: Boolean(workspace) });
	const { bots, isPending: botsPending, error: botsError, refetch } = useBots();
	const [chosen, setChosen] = useState<Step>();
	// A legacy assistant can supply the model, but it isn’t the bot being set up.
	const [assistant] = ownAssistants(bots);
	const firstBot = bots?.find(
		(bot) =>
			!bot.assistant &&
			!bot.deleted &&
			bot.createdBy !== null &&
			bot.createdBy.id === session.user?.id,
	);
	const offered = models.data?.models ?? [];
	// Without an assistant, as for a maker who deleted theirs, a model the workspace offers will do.
	const firstModel = assistant ? assistant.model : (offered[0]?.modelId ?? null);
	const hasModel = offered.some((model) => model.modelId === firstModel);
	// Coming back part way through picks up where the workspace says it got to.
	const inferred: Step = !workspace
		? "workspace"
		: !hasModel
			? "model"
			: firstBot
				? "invite"
				: "bot";
	const step = chosen ?? inferred;
	// Made, but not yet among the workspaces read back, so there is none to set up yet.
	const loading =
		(!workspace && step !== "workspace") ||
		(Boolean(workspace) && (models.isPending || botsPending));
	const failure = models.error ?? botsError;
	const index = counted.indexOf(step);
	const back = index > 0 ? counted[index - 1] : undefined;

	if (workspace) {
		if (standing.isPending) return <Splash />;
		if (!standing.data)
			return (
				<LoadFailure title="Couldn't start setup" error={standing.error} retry={standing.refetch} />
			);
		if (!standing.data.permissions.manageProviders) {
			return (
				<Navigate to="/$workspace" params={{ workspace: workspace.slug }} replace ignoreBlocker />
			);
		}
	}

	return (
		<WorkspaceSetupFrame
			current={index === -1 ? undefined : index}
			onBack={back ? () => setChosen(back) : undefined}
			onCancel={
				onCancel && step !== "ready"
					? () => {
							cancelling.current = true;
							onCancel();
						}
					: undefined
			}
		>
			{(loading || Boolean(failure)) && <PageTitle title="Workspace setup" />}
			{workspace && step !== "ready" && (
				<LeavingWorkspaceSetupGuard workspaceName={workspace.name} cancelling={cancelling} />
			)}
			{loading ? (
				<Text as="p" role="status" align="center" tone="muted">
					Loading your setup…
				</Text>
			) : failure ? (
				<Stack gap={4}>
					<Alert variant="destructive">{failureMessage(failure)}</Alert>
					<Button
						variant="secondary"
						onClick={() => void Promise.all([models.refetch(), refetch()])}
					>
						Try again
					</Button>
				</Stack>
			) : step === "workspace" ? (
				<WorkspaceStep
					workspace={workspace}
					firstName={session.user?.name.split(" ")[0]}
					onAddress={onAddress}
					onContinue={() => setChosen("model")}
				/>
			) : step === "model" ? (
				<ModelStep bot={assistant} onContinue={() => setChosen("bot")} />
			) : !workspace ? null : step === "bot" ? (
				<BotStep model={firstModel ?? null} made={firstBot} onCreated={() => setChosen("invite")} />
			) : step === "invite" ? (
				<InviteMembersStep workspaceId={workspace.id} onContinue={() => setChosen("ready")} />
			) : firstBot ? (
				<ReadyStep workspace={workspace} bot={firstBot} />
			) : (
				<BotStep
					model={firstModel ?? null}
					made={undefined}
					onCreated={() => setChosen("invite")}
				/>
			)}
		</WorkspaceSetupFrame>
	);
}

/**
 * Asks before a link, Back or closing the tab leaves a workspace made but not
 * set up. Cancel is let through: it settles what becomes of the workspace.
 */
function LeavingWorkspaceSetupGuard({
	workspaceName,
	cancelling,
}: {
	workspaceName: string;
	cancelling: RefObject<boolean>;
}) {
	const blocker = useBlocker({
		shouldBlockFn: ({ current, next }) => !cancelling.current && next.pathname !== current.pathname,
		enableBeforeUnload: () => !cancelling.current,
		withResolver: true,
	});
	return (
		<DeleteDialog
			open={blocker.status === "blocked"}
			onOpenChange={(open) => {
				if (!open) blocker.reset?.();
			}}
			title="Leave setup?"
			description={`${workspaceName} has been made but isn't set up yet. It stays in your workspaces, and opening it picks up setup where you left off.`}
			pending={false}
			confirmLabel="Leave"
			onDelete={() => blocker.proceed?.()}
		/>
	);
}

function WorkspaceSetupFrame({
	current,
	onBack,
	onCancel,
	children,
}: {
	/** Index in the counted steps. The greeting has no step number. */
	current?: number;
	onBack?: () => void;
	onCancel?: () => void;
	children: ReactNode;
}) {
	return (
		<Surface as="main" className="flex h-full flex-col overflow-y-auto">
			{current !== undefined && (
				<header className="grid shrink-0 grid-cols-centered items-center justify-items-start px-4 pt-safe-or-3 md:px-8 md:pt-7">
					{onBack && <PageBackLink label="Back" onClick={onBack} />}
					<Stepper
						current={current + 1}
						total={counted.length}
						className="col-start-2 h-8 max-md:h-11"
					/>
					{onCancel && (
						<Button variant="link" onClick={onCancel} className="justify-self-end">
							Cancel
						</Button>
					)}
				</header>
			)}
			<div className="grid flex-1 grid-cols-1 place-items-center px-4 py-6 md:py-10">
				<Stack gap={5} className="w-full min-w-0 max-w-md wrap-anywhere">
					{children}
				</Stack>
			</div>
		</Surface>
	);
}

function WorkspaceStep({
	workspace,
	firstName,
	onAddress,
	onContinue,
}: {
	workspace?: { id: string; name: string; slug: string };
	firstName?: string;
	onAddress: WorkspaceSetupProps["onAddress"];
	onContinue: () => void;
}) {
	const create = useCreateWorkspace();
	const update = useUpdateWorkspace(workspace?.id);
	const [name, setName] = useState(workspace?.name ?? "");
	const trimmed = name.trim();
	const pending = create.isPending || update.isPending;

	async function submit(event: FormEvent) {
		event.preventDefault();
		const slug = slugify(trimmed);
		if (!slug) return;
		if (workspace && trimmed === workspace.name) return onContinue();
		onAddress(slug);
		try {
			if (workspace) await update.mutateAsync({ name: trimmed, slug });
			else await create.mutateAsync({ name: trimmed, slug });
		} catch {
			onAddress(workspace?.slug);
			return;
		}
		onContinue();
	}

	return (
		<form onSubmit={submit} className="flex flex-col gap-5">
			<Stack gap={2}>
				<AuthHeading title="Name your workspace">
					It's just you for now. You can invite members later.
				</AuthHeading>
			</Stack>
			<Input
				aria-label="Workspace name"
				autoFocus
				value={name}
				onChange={(event) => setName(event.target.value)}
				maxLength={WORKSPACE_NAME_MAX_LENGTH}
				placeholder={firstName ? `e.g. ${firstName}'s bots` : "e.g. Acme"}
			/>
			{(create.error || update.error) && (
				<Alert variant="destructive">
					{failureMessage(create.error ?? update.error, {
						Conflict: "That workspace address is already taken.",
					})}
				</Alert>
			)}
			<Button type="submit" size="lg" disabled={!slugify(trimmed) || pending}>
				{pending ? "Saving…" : "Continue"}
			</Button>
		</form>
	);
}

/** Connecting a provider, then choosing which of its models the first bot runs on. */
function ModelStep({ bot, onContinue }: { bot?: Bot; onContinue: () => void }) {
	const providers = useModelProviders();
	const listing = useListFirstProviderModels();
	// Read from the workspace's providers rather than kept, so a sign-in finished
	// while choosing a model brings its models in.
	const [connectedId, setConnectedId] = useState<string>();
	/** Whether the dialog is open: `true` on the whole list, or on the built-in provider being edited. */
	const [adding, setAdding] = useState<true | BuiltInProviderId>();
	if (providers.isPending) {
		return (
			<Text as="p" role="status" align="center" tone="muted">
				Loading providers…
			</Text>
		);
	}
	if (!providers.data) {
		return (
			<>
				<Alert variant="destructive">{failureMessage(providers.error)}</Alert>
				<Button variant="secondary" onClick={() => void providers.refetch()}>
					Try again
				</Button>
			</>
		);
	}
	const connected = providers.data.find((provider) => provider.id === connectedId);
	return (
		<>
			{connected ? (
				<ChooseModelStep
					provider={connected}
					bot={bot}
					listing={listing}
					onChosen={onContinue}
					onEditProvider={setAdding}
					onOtherProvider={() => {
						listing.reset();
						setConnectedId(undefined);
					}}
				/>
			) : (
				<ConnectProviderStep
					providers={providers.data}
					onConnected={setConnectedId}
					onAddProvider={() => setAdding(true)}
				/>
			)}
			<Dialog open={adding !== undefined} onOpenChange={(open) => !open && setAdding(undefined)}>
				{adding !== undefined && (
					<AddProviderDialog
						providers={providers.data}
						startWith={adding === true ? undefined : adding}
						done={() => setAdding(undefined)}
						onAdded={async (provider) => {
							// Choosing a model shows why the list couldn't be fetched, if there is nothing to choose.
							await listing.mutateAsync(provider).catch(() => {});
							setConnectedId(provider.id);
							setAdding(undefined);
						}}
					/>
				)}
			</Dialog>
		</>
	);
}

/**
 * Adding a provider the way the Models settings do. Coming back part way, one
 * may already be connected with models to choose from; those are not offered
 * again, so they are listed to continue with.
 */
function ConnectProviderStep({
	providers,
	onConnected,
	onAddProvider,
}: {
	providers: readonly ModelProvider[];
	onConnected: (providerId: string) => void;
	onAddProvider: () => void;
}) {
	const { update } = useProviderActions();
	const ready = providers.filter(providerIsReady);

	/** Continues with one already connected, switching it back on if it was switched off. */
	async function continueWith(provider: ModelProvider) {
		if (update.isPending) return;
		// A new try, so an earlier one's failure no longer stands.
		update.reset();
		if (!provider.active) {
			await update.mutateAsync({ providerId: provider.id, json: { active: true } });
		}
		onConnected(provider.id);
	}

	return (
		<>
			<Stack gap={2}>
				<AuthHeading title="Connect a provider">
					Pick a model provider you already use. You can add more later.
				</AuthHeading>
			</Stack>
			{ready.length > 0 && (
				<SettingsGroup label="Connected">
					{ready.map((provider) => (
						<SettingsRow
							key={provider.id}
							icon={<ProviderTile name={provider.name} builtIn={provider.builtIn} />}
							label={provider.name}
							sub={formatCount(provider.models.length, "model", "models")}
							chevron
							onClick={() => continueWith(provider).catch(() => {})}
						/>
					))}
				</SettingsGroup>
			)}
			{update.error && <Alert variant="destructive">{failureMessage(update.error)}</Alert>}
			<Button
				size="lg"
				onClick={() => {
					update.reset();
					onAddProvider();
				}}
			>
				Choose a provider
			</Button>
		</>
	);
}

/**
 * Choosing the model the first bot thinks with, from those the provider just
 * connected lists, with the built-in providers' picks first. Only the one chosen is
 * switched on; more can be switched on later in the Models settings.
 */
function ChooseModelStep({
	provider,
	bot,
	listing,
	onChosen,
	onEditProvider,
	onOtherProvider,
}: {
	provider: ModelProvider;
	bot?: Bot;
	listing: ReturnType<typeof useListFirstProviderModels>;
	onChosen: () => void;
	onEditProvider: (builtIn: BuiltInProviderId) => void;
	onOtherProvider: () => void;
}) {
	const choose = useChooseFirstModel();
	// A subscription provider is added before it is signed in to, and lists its models once it is.
	const signInService = providerLacksCredential(provider)
		? builtInSignInService(provider.builtIn)
		: undefined;
	const starters = provider.builtIn
		? providerBuiltIn(provider.builtIn).models.map((model) => model.modelId)
		: [];
	const rank = (model: ProviderModel) => {
		const index = starters.indexOf(model.modelId);
		return index === -1 ? starters.length : index;
	};
	const choices = provider.models
		.filter((model) => !effectiveCapabilities(model).includes("embeddings"))
		.sort((a, b) => rank(a) - rank(b));
	const [chosenId, setChosenId] = useState(
		() => choices.find((model) => model.enabled && model.modelId === bot?.model)?.id,
	);
	const chosen = choices.find((model) => model.id === chosenId);
	const large = choices.length > MODEL_SEARCH_THRESHOLD;
	const [query, setQuery] = useState("");
	const shown = searchModels(choices, query);

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!chosen) return;
		try {
			await choose.mutateAsync({ provider, model: chosen });
		} catch {
			return;
		}
		onChosen();
	}

	if (choices.length === 0 && !signInService) {
		return (
			<NoModelsToChoose
				provider={provider}
				listing={listing}
				onEditProvider={onEditProvider}
				onOtherProvider={onOtherProvider}
			/>
		);
	}

	return (
		<>
			<Stack gap={2}>
				<AuthHeading title="Choose a model">
					Your first bot will use this model from {provider.name}.
				</AuthHeading>
			</Stack>
			{/* Reserve room for the full list so filtering moves the actions but keeps the input still. */}
			<form onSubmit={submit} className={cn("flex flex-col gap-5", large && "min-h-96")}>
				{choices.length === 0 && signInService ? (
					<Surface variant="muted" radius="2xl" className="overflow-hidden">
						<ProviderSignInRow provider={provider} service={signInService} />
					</Surface>
				) : (
					<Stack gap={3}>
						{large && (
							<FilterField
								label="Filter models"
								placeholder={`Filter ${choices.length} models`}
								value={query}
								onChange={setQuery}
							/>
						)}
						<section
							aria-label="Models"
							tabIndex={large ? 0 : undefined}
							className={large ? "max-h-52 overflow-y-auto" : undefined}
						>
							<SettingsGroup>
								{shown.length === 0 && <SettingsRow label={noMatchesLabel("models", query)} />}
								{shown.map((model) => (
									<SettingsRow
										key={model.id}
										icon={
											<ProviderTile
												name={provider.name}
												builtIn={chooseModelLogo(model.modelId, provider.builtIn)}
											/>
										}
										label={
											<Text className="block text-balance whitespace-normal wrap-anywhere">
												{modelName(model)}
											</Text>
										}
										aria-pressed={chosenId === model.id}
										trailing={
											<Check
												aria-hidden
												className={chosenId === model.id ? undefined : "invisible"}
											/>
										}
										onClick={() => setChosenId(model.id)}
									/>
								))}
							</SettingsGroup>
						</section>
					</Stack>
				)}
				{choose.error && <Alert variant="destructive">{failureMessage(choose.error)}</Alert>}
				<Button type="submit" size="lg" disabled={!chosen || choose.isPending}>
					{choose.isPending ? "Saving…" : "Continue"}
				</Button>
				<Button variant="ghost" onClick={onOtherProvider} className="self-center">
					Use another provider
				</Button>
			</form>
		</>
	);
}

/** Why a provider has no models to choose from: its list couldn't be fetched, or has no chat models. */
function explainNoModels(
	provider: ModelProvider,
	listingError: unknown,
): { title: string; failure: string } | { title: string; nextStep: string } {
	const { name } = provider;
	const local = runsLocally(provider);
	if (discoveryErrorTag(listingError) === "DiscoveryUnreachable") {
		return {
			title: `Can't reach ${name}`,
			failure: local
				? `Check the server URL and make sure ${name} is running.`
				: failureMessage(listingError),
		};
	}
	// Signing in to a subscription lists its models without setup asking, so only the provider has that failure.
	const failure = listingError ? failureMessage(listingError) : provider.lastTestError;
	if (failure) return { title: "Couldn't load models", failure };
	return {
		title: "No chat models available",
		nextStep: local
			? `Add a chat model in ${name}, then try again.`
			: `${name} didn't list any chat models. Try again, or use another provider.`,
	};
}

/** Which error the API answered a request for a provider's models with, if it answered with one. */
function discoveryErrorTag(listingError: unknown): string | undefined {
	return isApiFailure(listingError) ? listingError.error?._tag : undefined;
}

/** Whether it is a server members run themselves, so its URL can be corrected. */
function runsLocally({ builtIn }: ModelProvider): boolean {
	return builtIn !== null && providerBuiltIn(builtIn).hosting === "local";
}

/** In place of the models when the provider has none to choose from: why, with the ways on. */
function NoModelsToChoose({
	provider,
	listing,
	onEditProvider,
	onOtherProvider,
}: {
	provider: ModelProvider;
	listing: ReturnType<typeof useListFirstProviderModels>;
	onEditProvider: (builtIn: BuiltInProviderId) => void;
	onOtherProvider: () => void;
}) {
	const reason = listing.isPending ? undefined : explainNoModels(provider, listing.error);
	const { builtIn } = provider;
	// The dialog has a URL or a key to correct only for a built-in provider that isn't signed in to.
	const editable = builtIn !== null && builtInSignInService(builtIn) === undefined;
	const keyRejected = discoveryErrorTag(listing.error) === "DiscoveryCredentialsRejected";

	return (
		<>
			{/* Keep the actions in place while a retry replaces the explanation with a loading message. */}
			<Stack gap={5} justify="center" className="min-h-28 md:min-h-24">
				<Stack gap={2} role="status">
					<AuthHeading title={reason?.title ?? "Loading models…"}>
						{reason && "nextStep" in reason ? reason.nextStep : undefined}
					</AuthHeading>
				</Stack>
				{reason && "failure" in reason && (
					<Alert variant="destructive">
						<AlertDescription>{reason.failure}</AlertDescription>
					</Alert>
				)}
			</Stack>
			<Button size="lg" disabled={listing.isPending} onClick={() => listing.mutate(provider)}>
				Try again
			</Button>
			{editable && (
				<Button
					variant="secondary"
					size="lg"
					disabled={listing.isPending}
					onClick={() => onEditProvider(builtIn)}
				>
					{runsLocally(provider) && !keyRejected ? "Edit server URL" : "Edit provider"}
				</Button>
			)}
			<Button variant="ghost" onClick={onOtherProvider} className="self-center">
				Use another provider
			</Button>
		</>
	);
}

/**
 * The first bot starts in a private setup chat. Resume the same bot on reload.
 */
function BotStep({
	model,
	made,
	onCreated,
}: {
	model: string | null;
	made: Bot | undefined;
	onCreated: () => void;
}) {
	const create = useCreateBot();
	const [visibility, setVisibility] = useState<"personal" | "public">("personal");
	const [avatar, setAvatar] = useState<Avatar>({
		color: made?.color ?? "green",
		shape: made?.shape ?? "circle",
		eyes: made?.eyes ?? "pill",
	});
	const [part, setPart] = useState<Part>("shape");
	const [name, setName] = useState(made?.name ?? "");
	const trimmed = name.trim();

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (made) {
			onCreated();
			return;
		}
		if (!model || !trimmed) return;
		try {
			await create.mutateAsync({
				name: trimmed,
				model,
				...avatar,
				visibility,
			});
		} catch {
			return;
		}
		onCreated();
	}

	return (
		<form onSubmit={submit} className="flex flex-col gap-4 md:gap-5">
			<AuthHeading title="Make your first bot" />
			{!made && (
				<ChoiceCards
					label="Who will use this bot?"
					value={visibility}
					onChange={setVisibility}
					options={BOT_VISIBILITY_OPTIONS}
				/>
			)}
			<Row justify="center">
				<BotAvatar color={avatar.color} eyes={avatar.eyes} shape={avatar.shape} size={96} />
			</Row>
			{/* Keep the preview and name in view while the tiles scroll on a phone. */}
			<Surface
				variant="muted"
				radius="2xl"
				className="flex h-80 flex-col overflow-hidden md:h-avatar-editor"
			>
				<AvatarStep
					part={part}
					avatar={avatar}
					onPartChange={setPart}
					onChange={(parts) => setAvatar((was) => ({ ...was, ...parts }))}
				/>
			</Surface>
			<Input
				aria-label="Name"
				value={name}
				onChange={(event) => setName(event.target.value)}
				maxLength={BOT_NAME_MAX_LENGTH}
				placeholder="Give it a name"
			/>
			{!model && (
				<Alert variant="destructive">
					Choose a model first, so the bot has something to think with.
				</Alert>
			)}
			{create.error && <Alert variant="destructive">{failureMessage(create.error)}</Alert>}
			<Button
				type="submit"
				size="lg"
				disabled={(!made && (!model || !trimmed)) || create.isPending}
			>
				{create.isPending ? "Creating…" : made ? "Continue" : "Create bot"}
			</Button>
		</form>
	);
}

const isEmail = Schema.is(newWorkspaceInvitationSchema.fields.email);

/** Keep the domain together when the address needs a second line. */
function breakableEmail(email: string) {
	const at = email.lastIndexOf("@");
	return (
		<>
			{email.slice(0, at)}
			<wbr />
			{email.slice(at)}
		</>
	);
}

function InviteMembersStep({
	workspaceId,
	onContinue,
}: {
	workspaceId: string;
	onContinue: () => void;
}) {
	const invite = useSendInvitation(workspaceId);
	const [emails, setEmails] = useState<string[]>([]);
	const [draft, setDraft] = useState("");
	const [showError, setShowError] = useState(false);
	const [failed, setFailed] = useState<InvitationFailure[]>([]);
	const [sending, setSending] = useState(false);
	const inputId = useId();
	const input = useRef<HTMLInputElement>(null);
	const typed = draft.split(/[\s,;]+/).filter(Boolean);
	const invalid = typed.find((email) => !isEmail(email));
	const invalidEmail = showError ? invalid : undefined;
	// Invitations to the same address with different capitalization reach the same member.
	const recipients = [...new Set([...emails, ...typed.map((email) => email.toLowerCase())])];

	function validateDraft() {
		if (!invalid) return true;
		setShowError(true);
		input.current?.focus();
		return false;
	}

	function addDraft(event: FormEvent) {
		event.preventDefault();
		if (typed.length === 0 || !validateDraft()) return;
		setEmails(recipients);
		setDraft("");
		input.current?.focus();
	}

	function removeEmail(email: string) {
		setEmails(emails.filter((one) => one !== email));
		const remaining = typed.filter((one) => one.toLowerCase() !== email);
		if (remaining.length !== typed.length) setDraft(remaining.join(", "));
		setFailed((current) => current.filter((failure) => failure.email !== email));
		input.current?.focus();
	}

	async function send() {
		if (!validateDraft()) return;
		setSending(true);
		const failures = await sendInvitations(recipients, "editor", invite.mutateAsync);
		setSending(false);
		if (failures.length === 0) {
			onContinue();
			return;
		}
		// What went out is done; what is left is what to fix or skip.
		setFailed(failures);
		setEmails(failures.map((failure) => failure.email));
		setDraft("");
	}

	return (
		<form onSubmit={addDraft} className="flex flex-col gap-5">
			<Stack gap={2}>
				<AuthHeading title="Invite members">They’ll join with the Member role.</AuthHeading>
			</Stack>
			<Field data-invalid={Boolean(invalidEmail)}>
				<FieldLabel htmlFor={inputId}>Email addresses</FieldLabel>
				<Row gap={2}>
					<Input
						ref={input}
						id={inputId}
						aria-invalid={Boolean(invalidEmail)}
						aria-describedby={`${inputId}-${invalidEmail ? "error" : "hint"}`}
						inputMode="email"
						autoCapitalize="none"
						autoComplete="off"
						spellCheck={false}
						value={draft}
						onChange={(event) => {
							setDraft(event.target.value);
							setShowError(false);
						}}
						onKeyDown={(event) => {
							const last = emails.at(-1);
							if (event.key === "Backspace" && draft === "" && last) removeEmail(last);
						}}
						placeholder="name@example.com"
						disabled={sending}
					/>
					<Button type="submit" variant="outline" disabled={sending || typed.length === 0}>
						Add
					</Button>
				</Row>
				{invalidEmail ? (
					<FieldError id={`${inputId}-error`}>Check the email address “{invalidEmail}”.</FieldError>
				) : (
					<FieldDescription id={`${inputId}-hint`}>
						Separate with commas or spaces.
					</FieldDescription>
				)}
			</Field>
			{emails.length > 0 && (
				<Surface variant="card">
					{emails.map((email) => (
						<ListRow key={email}>
							<Text size="sm" className="min-w-0 flex-1 wrap-anywhere">
								{breakableEmail(email)}
							</Text>
							<IconButton
								label="Remove"
								aria-label={`Remove ${email}`}
								size="icon-lg"
								onClick={() => removeEmail(email)}
								disabled={sending}
							>
								<X aria-hidden />
							</IconButton>
						</ListRow>
					))}
				</Surface>
			)}
			{failed.length > 0 && (
				<Alert variant="destructive">
					{failed.map(({ email, reason }) => (
						<Text as="div" key={email}>
							{breakableEmail(email)}: {reason}
						</Text>
					))}
				</Alert>
			)}
			<Button type="button" size="lg" onClick={send} disabled={sending || recipients.length === 0}>
				{sending
					? "Sending…"
					: invalid || recipients.length === 0
						? "Send invitations"
						: `Send ${formatCount(recipients.length, "invitation", "invitations")}`}
			</Button>
			<Button variant="ghost" onClick={onContinue} disabled={sending} className="self-center">
				Skip for now
			</Button>
		</form>
	);
}

function ReadyStep({ workspace, bot }: { workspace: { id: string; slug: string }; bot: Bot }) {
	const navigate = useNavigate();
	const complete = useCompleteWorkspaceSetup();
	const interview = useStartInterview();

	async function finish() {
		try {
			await complete.mutateAsync({ workspaceId: workspace.id, botId: bot.id });
		} catch {
			return;
		}
		// The new bot asks its maker what it's for in a chat of its own, as its greeting says.
		const chat = await interview.mutateAsync(bot.id).catch(() => null);
		// WorkspaceSetup is outside any workspace, so this names one; the link helpers are for pages inside.
		if (chat) {
			await navigate({
				to: "/$workspace/bots/$bot/chats/$chat",
				params: { workspace: workspace.slug, bot: bot.address, chat: chat.id },
				replace: true,
			});
			return;
		}
		await navigate({
			to: "/$workspace/bots/$bot",
			params: { workspace: workspace.slug, bot: bot.address },
			replace: true,
		});
	}

	return (
		<>
			<AuthHeading title={`${bot.name} is ready`} />
			<Surface variant="muted" radius="2xl" padding={4}>
				<Row gap={3} align="start">
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={44} />
					<Stack gap={1} className="min-w-0">
						<Text weight="medium">Hi, I'm {bot.name}.</Text>
						<Text as="p" size="sm">
							Only you can read our setup chat.
						</Text>
						<Text as="p" size="sm" className="text-balance">
							Tell me about a task you often work on. I'll suggest instructions for you to review.
						</Text>
					</Stack>
				</Row>
			</Surface>
			{complete.error && <Alert variant="destructive">{failureMessage(complete.error)}</Alert>}
			<Button size="lg" disabled={complete.isPending} onClick={() => void finish()}>
				Start talking
			</Button>
		</>
	);
}
