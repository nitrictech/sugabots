import {
	Brain,
	Eye,
	Grid2x2,
	type IconComponent,
	Image,
	Mic,
	Pencil,
	Search,
	Wrench,
} from "@nitric/suga-icons";
import { type LivelyFace, LivelyGroup } from "@sugabots/avatars";
import {
	type Bot,
	type BuiltInProviderId,
	builtInSignInService,
	builtInSignsIn,
	effectiveCapabilities,
	type ModelProvider,
	type ProviderModel,
	type ProviderModelCapability,
	type ProviderSwitchOff,
	providerBuiltIn,
	providerIsUsable,
	providerLacksCredential,
	providerModelCapabilityCatalog,
	seededBuiltIns,
	type WorkspaceModelsResponse,
} from "@sugabots/contracts";
import { ProviderLogo } from "@sugabots/provider-logos";
import { Link, useRouter } from "@tanstack/react-router";
import {
	type ComponentProps,
	type FormEvent,
	type ReactNode,
	useDeferredValue,
	useId,
	useRef,
	useState,
} from "react";
import { useBackToLinkedPage, useLeave } from "@/lib/back-navigation.ts";
import { useBots, useModels } from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import { settingsSectionLink } from "@/lib/links.ts";
import { formatTimeAfterVerb } from "@/lib/list-time.ts";
import { MODEL_MAKER_NAMES } from "@/lib/model-makers.ts";
import { modelName, useModelProviders, useProviderActions } from "@/lib/model-providers.ts";
import { searchModels } from "@/lib/model-search.ts";
import { capitalise, formatCount } from "@/lib/name-list.ts";
import { NOT_A_SERVER_ADDRESS, parseProviderBaseUrl } from "@/lib/provider-url.ts";
import { MODEL_SEARCH_THRESHOLD } from "@/lib/screen-limits.ts";
import { noMatchesLabel } from "@/lib/search-filter.ts";
import { useSystemBots } from "@/lib/system-bots.ts";
import { BotAvatar, TurnTakingAvatar } from "@/shell/Bot.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
	DialogFormScroll,
} from "@/ui/patterns/dialog-form.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import {
	SettingsAddRow,
	SettingsChoiceRow,
	SettingsControlRow,
	SettingsDanger,
	SettingsGroup,
	SettingsPage,
	SettingsRow,
	SettingsRowAlert,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog, DialogDescription, DialogTrigger } from "@/ui/primitives/dialog.tsx";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
} from "@/ui/primitives/dropdown-menu.tsx";
import { FieldError } from "@/ui/primitives/field.tsx";
import { initialOf } from "@/ui/primitives/initial.ts";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/primitives/input-group.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow, RowIcon, RowInput, RowMenuTrigger, RowTitle } from "@/ui/primitives/list-row.tsx";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/primitives/popover.tsx";
import { ScrollArea } from "@/ui/primitives/scroll-area.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Spinner } from "@/ui/primitives/spinner.tsx";
import { StatusMessage } from "@/ui/primitives/status.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { ModelChoiceList } from "./ModelChoiceList.tsx";
import { ProviderSignInRow } from "./ProviderSignIn.tsx";
import { PageBack } from "./page-back.tsx";
import { ProviderFieldRow, savedKeyMask } from "./provider-field-row.tsx";

/*
 * One provider: how it is reached, which of its models bots may use, and
 * disconnecting it. A switched-off model is still listed, in its place, so
 * turning one on or off never moves the list under your pointer.
 */

/**
 * A provider's tile: its official logo for a built-in provider, and its first letter for
 * a custom provider, which has only a name.
 */
export function ProviderTile({
	name,
	builtIn,
	size = 28,
}: {
	name: string;
	builtIn: BuiltInProviderId | null;
	size?: 28 | 44;
}) {
	const large = size === 44;
	return (
		<RowIcon size={large ? "xl" : "default"}>
			{builtIn ? (
				<ProviderLogo builtIn={builtIn} className={large ? "size-6" : "size-3.5"} />
			) : (
				initialOf(name)
			)}
		</RowIcon>
	);
}

/** The bots on a model, as overlapping faces with a count past the first few. */
function BotFaces({ bots }: { bots: readonly Bot[] }) {
	if (bots.length === 0) return null;
	const shown = bots.slice(0, bots.length > 3 ? 2 : 3);
	const more = bots.length - shown.length;
	return (
		<Row aria-hidden className="ml-auto shrink-0">
			{shown.map((bot, index) => (
				<BotAvatar
					key={bot.id}
					color={bot.color}
					eyes={bot.eyes}
					shape={bot.shape}
					size={22}
					ringed={{ color: "var(--card)", width: 2 }}
					className={index > 0 ? "-ml-1.5" : undefined}
				/>
			))}
			{more > 0 && (
				<Badge variant="secondary" className="-ml-1.5">
					+{more}
				</Badge>
			)}
		</Row>
	);
}

/** A dialog can show more faces than a row beside a model menu. */
const FACE_ROWS = {
	dialog: { size: 28, fit: 8 },
	row: { size: 20, fit: 4 },
} as const;

/**
 * A single name fits beside the face. For a group, name the visible bots on hover
 * or keyboard focus and keep the rest behind one control.
 */
function NamedBotFaces({
	bots,
	label,
	layout = "dialog",
}: {
	bots: readonly Bot[];
	label: string;
	layout?: keyof typeof FACE_ROWS;
}) {
	const { size, fit } = FACE_ROWS[layout];
	const faced = bots.length > fit ? bots.slice(0, fit - 1) : bots;
	const others = bots.slice(faced.length);
	return (
		<LivelyGroup>
			<ul
				aria-label={label}
				className={
					layout === "dialog"
						? "flex flex-wrap items-center justify-center gap-1.5"
						: "flex flex-wrap items-center gap-1"
				}
			>
				{faced.map((bot) => (
					<li key={bot.id} className="flex min-w-0">
						{bots.length === 1 ? (
							<Row gap={1.5} role="img" aria-label={bot.name} className="min-w-0">
								<TurnTakingAvatar bot={bot} size={size} faceRef={null} />
								<Text size="sm" className="min-w-0 break-words">
									{bot.name}
								</Text>
							</Row>
						) : (
							<NamedBotFace bot={bot} size={size} />
						)}
					</li>
				))}
				{others.length > 0 && (
					<li>
						<OtherBots bots={others} />
					</li>
				)}
			</ul>
		</LivelyGroup>
	);
}

/** Hover to preview the other bots, or open the list by keyboard or touch to scroll it. */
function OtherBots({ bots }: { bots: readonly Bot[] }) {
	return (
		<Popover>
			<PopoverTrigger
				openOnHover
				delay={0}
				render={<Button type="button" variant="link" />}
				aria-description={LIST.format(bots.map((bot) => bot.name))}
			>
				{formatCount(bots.length, "other", "others")}
			</PopoverTrigger>
			<PopoverContent
				aria-label="Other bots"
				tabIndex={0}
				side="top"
				className="max-h-popover w-60 overflow-y-auto"
			>
				<ul aria-label="Other bots" className="flex flex-col gap-1.5">
					{bots.map((bot) => (
						<li key={bot.id} className="flex items-center gap-2">
							<BotAvatar
								color={bot.color}
								eyes={bot.eyes}
								shape={bot.shape}
								size={20}
								className="shrink-0"
							/>
							<Text className="min-w-0 break-words">{bot.name}</Text>
						</li>
					))}
				</ul>
			</PopoverContent>
		</Popover>
	);
}

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** A dialog opened by pointer focuses its first trigger; only keyboard focus should open its tooltip. */
function nameOnKeyboardFocusOnly(
	open: boolean,
	details: Parameters<NonNullable<ComponentProps<typeof Tooltip>["onOpenChange"]>>[1],
) {
	if (
		open &&
		details.reason === "trigger-focus" &&
		!(details.event.target as Element).matches(":focus-visible")
	) {
		details.cancel();
	}
}

/** One bot's face, which hops as the pointer or keyboard comes onto it and names the bot. */
function NamedBotFace({ bot, size }: { bot: Bot; size: number }) {
	const face = useRef<LivelyFace>(null);
	return (
		<Tooltip onOpenChange={nameOnKeyboardFocusOnly}>
			<TooltipTrigger
				render={<span />}
				role="img"
				aria-label={bot.name}
				tabIndex={0}
				className="flex"
				onPointerEnter={() => face.current?.hop()}
				onFocus={(event) => event.currentTarget.matches(":focus-visible") && face.current?.hop()}
			>
				<TurnTakingAvatar bot={bot} size={size} faceRef={face} />
			</TooltipTrigger>
			<TooltipContent className="max-w-64">
				<Text className="min-w-0 break-words">{bot.name}</Text>
			</TooltipContent>
		</Tooltip>
	);
}

/** The bots members talk to among `bots` on `modelId`. */
function memberFacingBotsOn(bots: readonly Bot[], modelId: string): Bot[] {
	return bots.filter((bot) => bot.model === modelId);
}

/**
 * What must keep running on each model id: new bots, which start on the
 * workspace's default, and the system bots. Switching such a model off, or its
 * provider, moves them to another as it goes; the server refuses any other
 * change that would stop offering it, such as removing its provider's key.
 */
function useModelHolders(): (modelId: string) => ModelHolders | undefined {
	const defaultModel = useModels().data?.defaultModel ?? null;
	const systemBotList = useSystemBots().data ?? [];
	return (modelId) => {
		const newBots = modelId === defaultModel;
		const systemBots = systemBotList.some((bot) => bot.model === modelId);
		return newBots || systemBots ? { newBots, systemBots } : undefined;
	};
}

interface ModelHolders {
	newBots: boolean;
	systemBots: boolean;
}

/** Why a model, or its provider, cannot be switched off. */
function heldReason({ newBots, systemBots }: ModelHolders, subject: string): string {
	const holders =
		newBots && systemBots
			? "New bots and system bots use"
			: newBots
				? "New bots use"
				: "System bots use";
	return `${holders} ${subject}. Choose another model for them under Models → Defaults first.`;
}

export function ProviderSettings({ providerId }: { providerId: string }) {
	const providers = useModelProviders();
	if (providers.isPending) return null;
	const provider = providers.data?.find((one) => one.id === providerId);
	if (!provider) {
		return (
			<EmptyState
				page="min"
				title={providers.error ? "Couldn't load this provider" : "Provider not found"}
			>
				{providers.error
					? failureMessage(providers.error)
					: "It may have been disconnected. Its models are no longer offered."}
			</EmptyState>
		);
	}
	return <ProviderPage key={provider.id} provider={provider} />;
}

function ProviderPage({ provider }: { provider: ModelProvider }) {
	const actions = useProviderActions();
	const usageHintId = useId();
	const router = useRouter();
	const { leaveForPage } = useLeave();
	const [disconnecting, setDisconnecting] = useState(false);
	const builtIn = provider.builtIn === null ? null : providerBuiltIn(provider.builtIn);
	// The ones every workspace starts with cannot be deleted, so disconnecting
	// one takes its key or sign-in away and switches it off, and adding it again brings it back.
	const seeded = provider.builtIn !== null && seededBuiltIns.includes(provider.builtIn);
	const signsIn = builtInSignsIn(provider.builtIn);
	const disconnect = seeded ? actions.update : actions.remove;
	const disconnectPending = disconnect.isPending || actions.signOut.isPending;
	const disconnectError = disconnect.error ?? actions.signOut.error;
	// Switching a provider off only stops what it offers; removing one deletes
	// every model it lists, including one held while the provider is off.
	const held = useCombinedHolders(seeded ? listOfferedModels(provider) : provider.models);
	const heldOn = useCombinedHolders(listOfferedModels(provider));
	const usage = useModelUsage();
	const [checkingUsage, setCheckingUsage] = useState(false);
	// Kept as they were when the dialog opened: once they move, the provider goes
	// off and would strand none, emptying the dialog while it disconnects.
	const [movingBots, setMovingBots] = useState<{
		action: "turn off" | "disconnect";
		stranded: StrandedModel[];
		held: ModelHolders | undefined;
	}>();
	const disconnectWarning = seeded
		? `${signsIn ? "It's signed out" : "Its key is removed"} and bots can no longer use its models. You can connect it again at any time.`
		: "Bots can no longer use its models. Adding it again means entering its details again.";

	/** The models switching the provider off would leave bots on, from fresh usage. */
	async function latestStranded() {
		setCheckingUsage(true);
		const latest = await usage.latest().finally(() => setCheckingUsage(false));
		return findStrandedModels(provider, latest);
	}

	async function switchOff() {
		const stranded = await latestStranded();
		if (stranded.length > 0 || heldOn) {
			setMovingBots({ action: "turn off", stranded, held: heldOn });
			return;
		}
		actions.update.mutate({ providerId: provider.id, json: { active: false } });
	}

	async function disconnectProvider() {
		if (!seeded) {
			await actions.remove.mutateAsync({ providerId: provider.id });
			return;
		}
		if (provider.signedIn) {
			await actions.signOut.mutateAsync({ providerId: provider.id });
		}
		await actions.update.mutateAsync({
			providerId: provider.id,
			json: { active: false, ...(provider.hasApiKey ? { apiKey: null } : {}) },
		});
	}

	async function confirmDisconnect() {
		try {
			await disconnectProvider();
		} catch {
			return;
		}
		leaveDisconnected();
	}

	function leaveDisconnected() {
		setDisconnecting(false);
		// Back to Models, or Models in the provider's place, so Back never returns to one
		// no longer connected.
		leaveForPage(router.buildLocation(settingsSectionLink("providers")).href);
	}

	return (
		<SettingsPage
			back={<BackToModels />}
			backOnWide
			hero={<ProviderTile name={provider.name} builtIn={provider.builtIn} size={44} />}
			title={<Text className="block break-words whitespace-normal">{provider.name}</Text>}
			description={
				<SpacedText
					className="break-words"
					parts={[
						// A built-in provider every workspace starts with was seeded, not added: its date is when the
						// workspace got it, not when anybody connected it.
						!seeded && `Added ${formatTimeAfterVerb(new Date(provider.createdAt), new Date())}`,
						provider.connectedBy && `Connected by ${provider.connectedBy.name}`,
					]}
				/>
			}
		>
			<SettingsGroup
				note={
					<Text id={usageHintId}>
						{provider.active
							? "Bots can use the models you turn on below."
							: "Bots can't use its models while it's off."}
					</Text>
				}
			>
				<SettingsRow
					label={provider.active ? "On" : "Off"}
					trailing={
						<Switch
							checked={provider.active}
							disabled={
								actions.update.isPending ||
								checkingUsage ||
								// Until usage is known, switching off could leave bots on its models unasked.
								(provider.active && !usage.known)
							}
							aria-label={`Use ${provider.name}`}
							aria-describedby={usageHintId}
							onCheckedChange={(active) =>
								active
									? actions.update.mutate({ providerId: provider.id, json: { active } })
									: switchOff()
							}
						/>
					}
				/>
				{actions.update.error && (
					<SettingsRowAlert>{failureMessage(actions.update.error)}</SettingsRowAlert>
				)}
			</SettingsGroup>
			<ProviderAccessGroup provider={provider} local={builtIn?.hosting === "local"} />
			<Models provider={provider} />
			<div className="break-words">
				<SettingsDanger
					label={`Disconnect ${provider.name}`}
					description="Bots using these models move to the ones you pick."
					action="Disconnect"
					onClick={async () => {
						const stranded = await latestStranded();
						if (stranded.length > 0 || held)
							setMovingBots({ action: "disconnect", stranded, held });
						else setDisconnecting(true);
					}}
					disabledReason={!usage.known || checkingUsage ? "Loading bots…" : undefined}
				/>
			</div>
			<Dialog
				open={movingBots !== undefined}
				onOpenChange={(open) => !open && setMovingBots(undefined)}
			>
				{movingBots && (
					<MoveBotsOffProviderDialog
						provider={provider}
						stranded={movingBots.stranded}
						held={movingBots.held}
						then={movingBots.action}
						warning={movingBots.action === "disconnect" ? disconnectWarning : undefined}
						onMoved={async () => {
							if (movingBots.action === "disconnect") {
								await disconnectProvider();
								leaveDisconnected();
							}
							setMovingBots(undefined);
						}}
						done={() => setMovingBots(undefined)}
					/>
				)}
			</Dialog>
			<DeleteDialog
				open={disconnecting}
				onOpenChange={setDisconnecting}
				title={`Disconnect ${provider.name}?`}
				description={disconnectWarning}
				confirmLabel="Disconnect"
				pending={disconnectPending}
				error={disconnectError ? failureMessage(disconnectError) : undefined}
				onDelete={confirmDisconnect}
			/>
		</SettingsPage>
	);
}

export function BackToModels() {
	const backToModels = useBackToLinkedPage();
	const back = (
		<Link
			{...settingsSectionLink("providers")}
			aria-label="Back to Models"
			onClick={backToModels}
		/>
	);
	return <PageBack label="Models" render={back} />;
}

/**
 * How the provider is reached. A hosted one is its key, or for a
 * subscription a sign-in; one you run is its address and an optional key; a custom one also
 * says which API it speaks.
 */
function ProviderAccessGroup({ provider, local }: { provider: ModelProvider; local: boolean }) {
	const actions = useProviderActions();
	const custom = provider.builtIn === null;
	const signInService = builtInSignInService(provider.builtIn);
	const resultId = useId();
	const tested = actions.test.data;
	const testError = actions.test.error
		? failureMessage(actions.test.error)
		: tested
			? tested.error
			: provider.lastTestError;
	const showResult = !actions.test.isPending && (tested !== undefined || !!testError);
	const held = useCombinedHolders(listOfferedModels(provider));

	return (
		<SettingsGroup
			label="Access"
			className="break-words"
			note={
				<Row gap={2.5} wrap>
					<Button
						variant="secondary"
						disabled={actions.test.isPending || providerLacksCredential(provider)}
						aria-busy={actions.test.isPending}
						aria-describedby={showResult ? resultId : undefined}
						onClick={() => actions.test.mutate({ providerId: provider.id })}
					>
						{actions.test.isPending && <Spinner aria-hidden />}
						Test provider
					</Button>
					{showResult && (
						<StatusMessage variant={tested?.reachable ? "success" : "error"}>
							<Text id={resultId} className="min-w-0 break-words">
								{tested?.reachable ? "Provider answered" : (testError ?? "Provider didn't answer.")}
							</Text>
						</StatusMessage>
					)}
				</Row>
			}
		>
			{(local || custom) && (
				<ServerUrlRow
					value={provider.baseUrl}
					placeholder={local ? "http://localhost:11434" : "https://llm.example.com/v1"}
					pending={actions.update.isPending}
					onSave={(baseUrl) =>
						actions.update.mutateAsync({
							providerId: provider.id,
							json: { baseUrl },
						})
					}
				/>
			)}
			{custom && (
				<SettingsChoiceRow
					label="API format"
					value={provider.apiFormat}
					onChange={(apiFormat) =>
						actions.update.mutate({ providerId: provider.id, json: { apiFormat } })
					}
					options={API_FORMATS}
				/>
			)}
			{signInService ? (
				<ProviderSignInRow
					provider={provider}
					service={signInService}
					signOutBlocked={held && heldReason(held, "one of its models")}
				/>
			) : (
				<KeyRow provider={provider} optional={local || custom} />
			)}
			{actions.update.error && (
				<SettingsRowAlert>{failureMessage(actions.update.error)}</SettingsRowAlert>
			)}
		</SettingsGroup>
	);
}

/** The two APIs a custom provider can speak. */
export const API_FORMATS = [
	{ value: "openai", label: "OpenAI" },
	{ value: "anthropic", label: "Anthropic" },
] as const;

function ServerUrlRow({
	value,
	placeholder,
	pending,
	onSave,
}: {
	value: string;
	placeholder: string;
	pending: boolean;
	onSave: (baseUrl: string) => Promise<unknown>;
}) {
	const [draft, setDraft] = useState<string>();
	const [problem, setProblem] = useState<string>();

	async function save(event: FormEvent) {
		event.preventDefault();
		if (draft === undefined) return;
		const baseUrl = parseProviderBaseUrl(draft);
		if (!baseUrl) {
			setProblem(NOT_A_SERVER_ADDRESS);
			return;
		}
		try {
			await onSave(baseUrl);
		} catch {
			// The group says what the server refused; the field stays as typed.
			return;
		}
		setDraft(undefined);
	}

	if (draft === undefined) {
		return (
			<ProviderFieldRow
				label="Server URL"
				action={
					<Button variant="outline" onClick={() => setDraft(value)}>
						Change
					</Button>
				}
			>
				<code>{value}</code>
			</ProviderFieldRow>
		);
	}
	return (
		<ProviderFieldForm
			label="Server URL"
			field={{
				autoFocus: true,
				inputMode: "url",
				value: draft,
				onChange: (event) => {
					setDraft(event.target.value);
					setProblem(undefined);
				},
				placeholder,
			}}
			submitDisabled={pending}
			problem={problem}
			onSubmit={save}
			onCancel={() => {
				setDraft(undefined);
				setProblem(undefined);
			}}
		/>
	);
}

/** Keep the input wide enough for a URL or key before fitting actions beside it. */
function ProviderFieldForm({
	label,
	fieldLabel = label,
	field,
	submitLabel = "Save",
	submitDisabled,
	problem,
	onSubmit,
	onCancel,
}: {
	label: string;
	/** Names the field for a screen reader, where `label` alone is too little. */
	fieldLabel?: string;
	field: ComponentProps<typeof RowInput>;
	submitLabel?: string;
	submitDisabled: boolean;
	problem: string | undefined;
	onSubmit: (event: FormEvent) => void;
	onCancel?: () => void;
}) {
	const id = useId();
	return (
		<SettingsControlRow label={label} htmlFor={id} stackOnPhone>
			<form onSubmit={onSubmit} className="flex min-w-0 flex-1 flex-wrap items-start gap-2.5">
				<div className="grid min-w-field-wide flex-1 gap-1.5">
					<RowInput
						id={id}
						mono
						aria-label={fieldLabel}
						autoComplete="off"
						spellCheck={false}
						aria-invalid={!!problem}
						aria-describedby={problem ? `${id}-error` : undefined}
						{...field}
					/>
					<FieldError
						errors={problem ? [{ message: problem }] : undefined}
						id={`${id}-error`}
						className="min-w-0 break-words"
					/>
				</div>
				<Row gap={2} className="ml-auto">
					{onCancel && (
						<Button variant="secondary" type="button" onClick={onCancel}>
							Cancel
						</Button>
					)}
					<Button type="submit" disabled={submitDisabled}>
						{submitLabel}
					</Button>
				</Row>
			</form>
		</SettingsControlRow>
	);
}

/**
 * What must keep running on any of `models`, all of them together, or nothing
 * when none is held.
 */
function useCombinedHolders(models: readonly ProviderModel[]): ModelHolders | undefined {
	const findHolders = useModelHolders();
	const held = models.flatMap((model) => findHolders(model.modelId) ?? []);
	if (held.length === 0) return undefined;
	return {
		newBots: held.some((holders) => holders.newBots),
		systemBots: held.some((holders) => holders.systemBots),
	};
}

/**
 * The workspace's bots: `known` once they and the models they could move to
 * have loaded, and `latest` to refetch both before acting, as the cached ones
 * may predate another tab's changes.
 */
function useModelUsage() {
	const bots = useBots();
	const models = useModels();
	return {
		bots: bots.bots ?? [],
		known: bots.bots !== undefined && models.data !== undefined,
		latest: async (): Promise<readonly Bot[]> => {
			const [latestBots] = await Promise.all([bots.refetch(), models.refetch()]);
			return latestBots.data ?? [];
		},
	};
}

type OfferedModel = WorkspaceModelsResponse["models"][number];

type SettingMoves = Pick<ProviderSwitchOff, "newBotsTo" | "systemBotsTo">;

/**
 * Where what runs on models going off can move: `candidates`, the switched-on
 * models but those `leaving`, and the moves of the workspace's settings in
 * `held`. Each setting moves only as it is chosen, never with the bots, so the
 * default changes only when someone means it to.
 */
function useMoveChoices(
	held: ModelHolders | undefined,
	leaving: (candidate: OfferedModel) => boolean,
) {
	const models = useModels().data;
	const candidates = (models?.models ?? []).filter((candidate) => !leaving(candidate));
	// The one new bots use, if it is among them, else the first.
	const suggested = candidates.some((candidate) => candidate.modelId === models?.defaultModel)
		? (models?.defaultModel ?? undefined)
		: candidates[0]?.modelId;
	/** `picked` while it is still offered, else the suggested one, so a pick switched off since falls back. */
	const offeredOr = (picked: string | undefined) =>
		candidates.some((candidate) => candidate.modelId === picked) ? picked : suggested;
	const [chosenSettings, setChosenSettings] = useState<SettingMoves>({});
	const settingMoves: SettingMoves = {
		newBotsTo: held?.newBots ? offeredOr(chosenSettings.newBotsTo) : undefined,
		systemBotsTo: held?.systemBots ? offeredOr(chosenSettings.systemBotsTo) : undefined,
	};
	return {
		candidates,
		offeredOr,
		settingMoves,
		changeSettingMoves: (change: SettingMoves) =>
			setChosenSettings((was) => ({ ...was, ...change })),
	};
}

/** What `held` names, as a sentence would: new bots, compaction, or both. */
function holderNames({ newBots, systemBots }: ModelHolders): string[] {
	return [...(newBots ? ["new bots"] : []), ...(systemBots ? ["compaction"] : [])];
}

/** Keep the bots and their names outside the menu button. Both model names can wrap. */
function MoveToRow({
	from,
	detail,
	label,
	candidates,
	value,
	onChange,
}: {
	from: string;
	detail: ReactNode;
	/** What moves, as the menu button announces it: "Move new bots to". */
	label: string;
	candidates: readonly OfferedModel[];
	value: string | undefined;
	onChange: (modelId: string) => void;
}) {
	const chosen = candidates.find((candidate) => candidate.modelId === value);
	const name = chosen ? modelName(chosen) : value;
	return (
		<ListRow variant="field" className="flex-wrap gap-y-1">
			<Stack gap={1} className="min-w-36 flex-1 break-words">
				<RowTitle>{from}</RowTitle>
				{detail}
			</Stack>
			<div className="min-w-40 flex-1">
				<DropdownMenu>
					<RowMenuTrigger label={`${label}: ${name}`}>
						<Text className="min-w-0 flex-1 break-words">{name}</Text>
					</RowMenuTrigger>
					<DropdownMenuContent align="end" className="w-auto min-w-48 max-w-72">
						<DropdownMenuRadioGroup
							value={value}
							onValueChange={(modelId: string) => onChange(modelId)}
						>
							{candidates.map((candidate) => (
								<DropdownMenuRadioItem
									key={`${candidate.providerId}:${candidate.modelId}`}
									value={candidate.modelId}
								>
									<Text className="min-w-0 break-words">{modelName(candidate)}</Text>
								</DropdownMenuRadioItem>
							))}
						</DropdownMenuRadioGroup>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</ListRow>
	);
}

/** A row for each workspace setting on a model being switched off, with the model it moves to. */
function SettingMoveRows({
	held,
	candidates,
	moves,
	onChange,
}: {
	held: ModelHolders;
	candidates: readonly OfferedModel[];
	moves: SettingMoves;
	onChange: (change: SettingMoves) => void;
}) {
	return (
		<>
			{held.newBots && (
				<MoveToRow
					from="New bots"
					detail={
						<Text size="xs" tone="muted">
							The model new bots start on
						</Text>
					}
					label="Move new bots to"
					candidates={candidates}
					value={moves.newBotsTo}
					onChange={(newBotsTo) => onChange({ newBotsTo })}
				/>
			)}
			{held.systemBots && (
				<MoveToRow
					from="System bots"
					detail={
						<Text size="xs" tone="muted">
							Built-in system tasks, like compacting long chats
						</Text>
					}
					label="Move system bots to"
					candidates={candidates}
					value={moves.systemBotsTo}
					onChange={(systemBotsTo) => onChange({ systemBotsTo })}
				/>
			)}
		</>
	);
}

interface StrandedModel {
	model: ProviderModel;
	bots: Bot[];
}

/** The provider's offered models that bots would be left on if it went off. */
function findStrandedModels(
	provider: ModelProvider,
	workspaceBots: readonly Bot[],
): StrandedModel[] {
	return listOfferedModels(provider).flatMap((model) => {
		const bots = memberFacingBotsOn(workspaceBots, model.modelId);
		return bots.length > 0 ? [{ model, bots }] : [];
	});
}

/**
 * Switching off or disconnecting a provider whose models bots, new bots or
 * compaction still run on: where each moves, from the models other providers
 * offer, starting on the one new bots use. They move and the provider goes off
 * together, so nothing is left on a model that is off.
 */
function MoveBotsOffProviderDialog({
	provider,
	stranded,
	held,
	then,
	warning,
	onMoved,
	done,
}: {
	provider: ModelProvider;
	stranded: readonly StrandedModel[];
	held: ModelHolders | undefined;
	then: "turn off" | "disconnect";
	/** What else happens, said as the plain confirmation would. */
	warning?: string;
	/** After the bots have moved and the provider is off. */
	onMoved: () => Promise<void>;
	done: () => void;
}) {
	const actions = useProviderActions();
	const { candidates, offeredOr, settingMoves, changeSettingMoves } = useMoveChoices(
		held,
		(candidate) => candidate.providerId === provider.id,
	);
	const [chosen, setChosen] = useState<Record<string, string>>({});
	const chooseDestination = (modelId: string) => offeredOr(chosen[modelId]);
	const moveBots = stranded.flatMap(({ model }) => {
		const to = chooseDestination(model.modelId);
		return to ? [{ from: model.modelId, to }] : [];
	});
	const [error, setError] = useState<unknown>();
	const [pending, setPending] = useState(false);
	const botCount = stranded.reduce((total, { bots }) => total + bots.length, 0);
	const verb = then === "disconnect" ? "disconnect" : "turn off";
	const users = [
		...(botCount > 0 ? [formatCount(botCount, "bot", "bots")] : []),
		...(held ? holderNames(held) : []),
	];
	const uses = users.length === 1 && botCount === 1 ? "uses" : "use";

	async function submit(event: FormEvent) {
		event.preventDefault();
		setError(undefined);
		setPending(true);
		try {
			await actions.switchOff.mutateAsync({ providerId: provider.id, moveBots, ...settingMoves });
			await onMoved();
		} catch (cause) {
			setError(cause);
		} finally {
			setPending(false);
		}
	}

	return (
		<DialogForm onSubmit={submit}>
			<div className="break-all">
				<DialogFormHeader
					title={
						then === "disconnect" ? `Disconnect ${provider.name}` : `Turn off ${provider.name}`
					}
				/>
			</div>
			<DialogFormBody>
				<DialogDescription className="break-words">
					{capitalise(LIST.format(users))} {uses} {provider.name}'s models. Choose the model each
					moves to.
				</DialogDescription>
				{warning && <DialogDescription>{warning}</DialogDescription>}
				{candidates.length === 0 ? (
					<Alert variant="destructive">
						Turn on a model at another provider first, so there's one to move to.
					</Alert>
				) : (
					<SettingsGroup>
						{stranded.map(({ model, bots }) => (
							<MoveToRow
								key={model.id}
								from={modelName(model)}
								detail={
									<NamedBotFaces bots={bots} label={`Bots on ${modelName(model)}`} layout="row" />
								}
								label={`Move ${modelName(model)} bots to`}
								candidates={candidates}
								value={chooseDestination(model.modelId)}
								onChange={(modelId) => setChosen({ ...chosen, [model.modelId]: modelId })}
							/>
						))}
						{held && (
							<SettingMoveRows
								held={held}
								candidates={candidates}
								moves={settingMoves}
								onChange={changeSettingMoves}
							/>
						)}
					</SettingsGroup>
				)}
				{error !== undefined && (
					<Alert className="min-w-0 break-words" variant="destructive">
						{failureMessage(error)}
					</Alert>
				)}
			</DialogFormBody>
			<DialogFormFooter
				action={held ? `Move and ${verb}` : `Move bots and ${verb}`}
				actionDisabled={candidates.length === 0 || pending}
				onCancel={done}
			/>
		</DialogForm>
	);
}

/** The models the provider offers bots: none unless it is usable, connected and switched on. */
function listOfferedModels(provider: ModelProvider): ProviderModel[] {
	return providerIsUsable(provider) ? provider.models.filter((model) => model.enabled) : [];
}

/** The key, masked once saved; Replace swaps it for a new one. */
function KeyRow({ provider, optional }: { provider: ModelProvider; optional: boolean }) {
	const actions = useProviderActions();
	const held = useCombinedHolders(listOfferedModels(provider));
	const reasonId = useId();
	const [replacing, setReplacing] = useState(!provider.hasApiKey && !optional);
	const [apiKey, setApiKey] = useState("");

	async function save(event: FormEvent) {
		event.preventDefault();
		if (!apiKey) return;
		try {
			await actions.update.mutateAsync({
				providerId: provider.id,
				// A key is what connects a provider that was disconnected.
				json: { apiKey, ...(provider.active ? {} : { active: true }) },
			});
		} catch {
			return;
		}
		setApiKey("");
		setReplacing(false);
	}

	if (!replacing) {
		const removable = optional && provider.hasApiKey;
		const blocked = removable && held ? heldReason(held, "one of its models") : undefined;
		return (
			<>
				<ProviderFieldRow
					label="API key"
					action={
						<>
							{removable && (
								<Button
									variant="ghost"
									disabled={actions.update.isPending || blocked !== undefined}
									title={blocked}
									aria-describedby={blocked ? reasonId : undefined}
									onClick={() =>
										actions.update.mutate({ providerId: provider.id, json: { apiKey: null } })
									}
								>
									Remove
								</Button>
							)}
							<Button
								variant="outline"
								disabled={actions.update.isPending}
								onClick={() => {
									actions.update.reset();
									setReplacing(true);
								}}
							>
								{provider.hasApiKey ? "Replace" : "Add"}
							</Button>
						</>
					}
				>
					{provider.hasApiKey ? <code>{savedKeyMask}</code> : "None"}
				</ProviderFieldRow>
				{blocked && (
					<ListRow variant="message">
						<Text id={reasonId} size="xs" tone="muted">
							{blocked}
						</Text>
					</ListRow>
				)}
				{actions.update.error && (
					<SettingsRowAlert>{failureMessage(actions.update.error)}</SettingsRowAlert>
				)}
			</>
		);
	}
	return (
		<ProviderFieldForm
			label="API key"
			fieldLabel={`${provider.name} API key`}
			field={{
				type: "password",
				autoFocus: provider.hasApiKey || optional,
				value: apiKey,
				onChange: (event) => setApiKey(event.target.value),
				placeholder: "Paste your key",
			}}
			submitDisabled={!apiKey || actions.update.isPending}
			problem={actions.update.error ? failureMessage(actions.update.error) : undefined}
			onSubmit={save}
			onCancel={
				provider.hasApiKey || optional
					? () => {
							if (actions.update.isError) actions.update.reset();
							setApiKey("");
							setReplacing(false);
						}
					: undefined
			}
		/>
	);
}

const capabilityIcons: Record<ProviderModelCapability, IconComponent> = {
	tools: Wrench,
	vision: Eye,
	images: Image,
	audio: Mic,
	thinking: Brain,
	embeddings: Grid2x2,
};

/** What a model can do, as small icons after its line; a capability switched off is left out. */
function CapabilityIcons({ model }: { model: ProviderModel }) {
	const on = effectiveCapabilities(model);
	return (
		<>
			{providerModelCapabilityCatalog
				.filter((entry) => on.includes(entry.key))
				.map((entry) => {
					const Icon = capabilityIcons[entry.key];
					return (
						<Tooltip key={entry.key}>
							<TooltipTrigger
								render={
									<Icon
										aria-hidden={false}
										role="img"
										aria-label={entry.name}
										className="shrink-0"
									/>
								}
							/>
							<TooltipContent side="bottom">{entry.name}</TooltipContent>
						</Tooltip>
					);
				})}
		</>
	);
}

/** The provider list and the dialog for moving bots search the same model names and IDs. */
function ModelSearch({
	count,
	value,
	onChange,
}: {
	count: number;
	value: string;
	onChange: (value: string) => void;
}) {
	return (
		<InputGroup className="shrink-0">
			<InputGroupInput
				type="search"
				aria-label="Search models"
				placeholder={`Search ${count} models`}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if (event.key !== "Escape" || value === "") return;
					// Clear the search before a second Escape closes the dialog.
					event.stopPropagation();
					onChange("");
				}}
			/>
			<InputGroupAddon>
				<Search aria-hidden />
			</InputGroupAddon>
		</InputGroup>
	);
}

/** Keep search in reach and the list height steady as the number of matches changes. */
function ScrollingWhen({ large, children }: { large: boolean; children: ReactNode }) {
	if (!large) return children;
	return (
		<ScrollArea role="region" aria-label="Model list" className="mx-1 mb-1 h-tool-list">
			{children}
		</ScrollArea>
	);
}

/** A query can be an entire model ID, so let the empty message wrap too. */
function NoModelsRow({ query }: { query: string }) {
	return (
		<ListRow>
			<Text role="status" size="sm" tone="muted" className="min-w-0 break-words text-pretty">
				{query.trim()
					? noMatchesLabel("models", query)
					: "No models yet. Refresh the list once it's connected."}
			</Text>
		</ListRow>
	);
}

/** Who makes a model on a provider that resells many: OpenRouter names it `maker/model`. */
function parseMaker(model: ProviderModel): string | undefined {
	const slash = model.modelId.indexOf("/");
	return slash > 0 ? model.modelId.slice(0, slash) : undefined;
}

function makerLabel(maker: string): string {
	return MODEL_MAKER_NAMES[maker] ?? maker.charAt(0).toUpperCase() + maker.slice(1);
}

function Models({ provider }: { provider: ModelProvider }) {
	const actions = useProviderActions();
	const usage = useModelUsage();
	const findHolders = useModelHolders();
	const [search, setSearch] = useState("");
	const [adding, setAdding] = useState(false);
	const [checkingUsage, setCheckingUsage] = useState(false);
	const [movingOff, setMovingOff] = useState<ProviderModel>();
	const query = useDeferredValue(search.trim());
	const large = provider.models.length > MODEL_SEARCH_THRESHOLD;
	// Switched-on models lead, as they were when the page opened, so a row never moves under the toggle just used.
	const [onWhenOpened] = useState(
		() => new Set(provider.models.filter((model) => model.enabled).map((model) => model.id)),
	);
	const shown = searchModels(provider.models, query.toLowerCase()).sort(
		(a, b) => Number(onWhenOpened.has(b.id)) - Number(onWhenOpened.has(a.id)),
	);
	const error = actions.setModel.error ?? actions.discoverModels.error;
	const custom = provider.builtIn === null;

	/**
	 * Switches the model off, or asks where its bots, new bots or compaction go
	 * first. Decided on fresh bots and models, as the cached ones may predate
	 * another tab's changes.
	 */
	async function switchOff(model: ProviderModel) {
		setCheckingUsage(true);
		const latest = await usage.latest().finally(() => setCheckingUsage(false));
		const strandsBots = memberFacingBotsOn(latest, model.modelId).length > 0;
		if (strandsBots || findHolders(model.modelId) !== undefined) {
			setMovingOff(model);
			return;
		}
		actions.setModel.mutate({ providerId: provider.id, modelId: model.id, enabled: false });
	}

	return (
		<SettingsGroup
			label="Models"
			className="break-words"
			action={
				<Button
					variant="outline"
					disabled={actions.discoverModels.isPending || providerLacksCredential(provider)}
					onClick={() => actions.discoverModels.mutate({ providerId: provider.id })}
				>
					{actions.discoverModels.isPending ? "Refreshing…" : "Refresh list"}
				</Button>
			}
			note="Only switched-on models show up when choosing a bot's model."
		>
			{(large || search !== "") && (
				<ListRow variant="field">
					<ModelSearch count={provider.models.length} value={search} onChange={setSearch} />
				</ListRow>
			)}
			<ScrollingWhen large={large}>
				{shown.length === 0 && <NoModelsRow query={query} />}
				{shown.map((model) => {
					const bots = memberFacingBotsOn(usage.bots, model.modelId);
					const used = bots.length === 0 ? "Not used yet" : formatCount(bots.length, "bot", "bots");
					const who = large ? makerLabel(parseMaker(model) ?? provider.name) : used;
					const detailsId = `model-${model.id}-details`;
					const held = model.enabled ? findHolders(model.modelId) : undefined;
					return (
						<ListRow key={model.id} className="@container">
							<Row gap={2.5} className="min-w-0 flex-1 @max-sm:flex-wrap @max-sm:gap-y-1">
								{/* On a phone the faces share the detail line, leaving the full width for the name. */}
								<Stack gap={0.5} className="min-w-0 flex-1 @max-sm:contents">
									<Row gap={1.5} wrap className="min-w-0 @max-sm:w-full">
										<RowTitle className="min-w-0 break-words">{modelName(model)}</RowTitle>
										{held?.newBots && <Badge variant="secondary">Default</Badge>}
										{held?.systemBots && <Badge variant="secondary">System bots</Badge>}
									</Row>
									<Text
										id={detailsId}
										size="xs"
										tone="muted"
										className="flex min-w-0 flex-wrap items-center gap-1.5"
									>
										<span className="min-w-0">{who}</span>
										<CapabilityIcons model={model} />
									</Text>
								</Stack>
								<BotFaces bots={bots} />
							</Row>
							{custom && <EditCapabilities provider={provider} model={model} />}
							<Switch
								checked={model.enabled}
								disabled={
									!provider.active ||
									actions.setModel.isPending ||
									checkingUsage ||
									// Until usage is known, switching off could leave bots on it unasked.
									(model.enabled && !usage.known)
								}
								aria-label={`Bots can use ${modelName(model)}`}
								aria-describedby={detailsId}
								onCheckedChange={(enabled) =>
									enabled
										? actions.setModel.mutate({
												providerId: provider.id,
												modelId: model.id,
												enabled,
											})
										: switchOff(model)
								}
							/>
						</ListRow>
					);
				})}
			</ScrollingWhen>
			<Dialog
				open={movingOff !== undefined}
				onOpenChange={(open) => !open && setMovingOff(undefined)}
			>
				{movingOff && (
					<MoveBotsDialog
						provider={provider}
						model={movingOff}
						bots={memberFacingBotsOn(usage.bots, movingOff.modelId)}
						held={findHolders(movingOff.modelId)}
						done={() => setMovingOff(undefined)}
					/>
				)}
			</Dialog>
			{custom &&
				(adding ? (
					<AddModelRow provider={provider} done={() => setAdding(false)} />
				) : (
					<SettingsAddRow label="Add model" onClick={() => setAdding(true)} />
				))}
			{error && <SettingsRowAlert>{failureMessage(error)}</SettingsRowAlert>}
		</SettingsGroup>
	);
}

/**
 * Switching off a model bots, new bots or compaction still run on: which of the
 * other switched-on models each moves to, starting on the one new bots use.
 * They move and the model goes off together, so nothing is left on a model
 * that is off.
 */
function MoveBotsDialog({
	provider,
	model,
	bots,
	held,
	done,
}: {
	provider: ModelProvider;
	model: ProviderModel;
	bots: readonly Bot[];
	held: ModelHolders | undefined;
	done: () => void;
}) {
	const actions = useProviderActions();
	const { candidates, offeredOr, settingMoves, changeSettingMoves } = useMoveChoices(
		held,
		(candidate) => candidate.modelId === model.modelId,
	);
	const [search, setSearch] = useState("");
	const query = useDeferredValue(search.trim());
	const [picked, setPicked] = useState<string>();
	// Follows the models as they load or change, until someone picks one.
	const chosen = offeredOr(picked);
	const shown = searchModels(candidates, query.toLowerCase());
	const name = modelName(model);
	const hasBots = bots.length > 0;

	async function submit(event: FormEvent) {
		event.preventDefault();
		if (!chosen) return;
		try {
			await actions.switchOffModel.mutateAsync({
				providerId: provider.id,
				modelId: model.id,
				moveBotsTo: hasBots ? chosen : undefined,
				...settingMoves,
			});
		} catch {
			return;
		}
		done();
	}

	return (
		<DialogForm onSubmit={submit}>
			<div className="break-all">
				<DialogFormHeader title={`Turn off ${name}`} />
			</div>
			<DialogFormBody>
				<DialogDescription className="break-words">
					{hasBots
						? `${bots.length === 1 ? "This bot uses" : "These bots use"} ${name}${held ? `, and so do ${LIST.format(holderNames(held))}` : ""}.`
						: `${capitalise(LIST.format(held ? holderNames(held) : []))} use ${name}.`}
					{candidates.length > 0 &&
						(hasBots
							? ` Choose the model to move ${bots.length === 1 && !held ? "it" : "them"} to.`
							: " Choose the model each moves to.")}
				</DialogDescription>
				{hasBots && <NamedBotFaces bots={bots} label={`Bots on ${name}`} />}
				{candidates.length === 0 ? (
					<Alert variant="destructive">
						<Text className="min-w-0 break-words">
							{name} is the only model turned on. Turn on another first, so there's one to move to.
						</Text>
					</Alert>
				) : (
					<>
						{hasBots && (candidates.length > MODEL_SEARCH_THRESHOLD || search !== "") && (
							<ModelSearch count={candidates.length} value={search} onChange={setSearch} />
						)}
						{hasBots && (
							<DialogFormScroll height="picker-tall">
								{shown.length > 0 ? (
									<ModelChoiceList models={shown} chosen={chosen} onChoose={setPicked} />
								) : (
									<SettingsGroup>
										<NoModelsRow query={query} />
									</SettingsGroup>
								)}
							</DialogFormScroll>
						)}
						{held && (
							<SettingsGroup>
								<SettingMoveRows
									held={held}
									candidates={candidates}
									moves={settingMoves}
									onChange={changeSettingMoves}
								/>
							</SettingsGroup>
						)}
					</>
				)}
				{actions.switchOffModel.error && (
					<Alert variant="destructive" className="min-w-0 break-words">
						{failureMessage(actions.switchOffModel.error)}
					</Alert>
				)}
			</DialogFormBody>
			<DialogFormFooter
				action={
					held
						? "Move and turn off"
						: bots.length === 1
							? "Move bot and turn off"
							: "Move bots and turn off"
				}
				actionDisabled={!chosen || actions.switchOffModel.isPending}
				onCancel={done}
			/>
		</DialogForm>
	);
}

/** A model a custom server has but does not list, added by its id. */
function AddModelRow({ provider, done }: { provider: ModelProvider; done: () => void }) {
	const actions = useProviderActions();
	const [modelId, setModelId] = useState("");
	return (
		<ProviderFieldForm
			label="Model ID"
			field={{
				autoFocus: true,
				value: modelId,
				onChange: (event) => setModelId(event.target.value),
				placeholder: "e.g. llama-3.3-70b",
			}}
			submitLabel="Add"
			submitDisabled={!modelId.trim() || actions.addModel.isPending}
			problem={actions.addModel.error ? failureMessage(actions.addModel.error) : undefined}
			onSubmit={(event) => {
				event.preventDefault();
				if (!modelId.trim()) return;
				actions.addModel.mutate(
					{ providerId: provider.id, modelId: modelId.trim() },
					{ onSuccess: done },
				);
			}}
			onCancel={done}
		/>
	);
}

/**
 * A custom server says nothing about what its models can do, so what they can
 * is set by hand here: tools, images and the rest.
 */
function EditCapabilities({ provider, model }: { provider: ModelProvider; model: ProviderModel }) {
	const [open, setOpen] = useState(false);
	const label = `What ${modelName(model)} can do`;
	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<Tooltip>
				<TooltipTrigger
					render={
						<DialogTrigger render={<Button variant="ghost" size="icon" />} aria-label={label} />
					}
				>
					<Pencil aria-hidden />
				</TooltipTrigger>
				<TooltipContent side="bottom" className="max-w-64">
					<Text className="min-w-0 break-words">{label}</Text>
				</TooltipContent>
			</Tooltip>
			{open && <CapabilitiesDialog provider={provider} model={model} done={() => setOpen(false)} />}
		</Dialog>
	);
}

function CapabilitiesDialog({
	provider,
	model,
	done,
}: {
	provider: ModelProvider;
	model: ProviderModel;
	done: () => void;
}) {
	const actions = useProviderActions();
	const [chosen, setChosen] = useState<ProviderModelCapability[]>(effectiveCapabilities(model));
	const descriptionId = useId();
	// A model added by hand has whatever you say. One the server listed has what
	// it said, and each of those can only be switched off.
	const byHand = model.source === "manual";
	const offered = byHand
		? providerModelCapabilityCatalog
		: providerModelCapabilityCatalog.filter((entry) => model.capabilities.includes(entry.key));

	async function submit(event: FormEvent) {
		event.preventDefault();
		try {
			await actions.updateModel.mutateAsync({
				providerId: provider.id,
				modelId: model.id,
				json: byHand
					? { capabilities: chosen }
					: {
							disabledCapabilities: model.capabilities.filter(
								(capability) => !chosen.includes(capability),
							),
						},
			});
		} catch {
			return;
		}
		done();
	}

	return (
		<DialogForm width="compact" onSubmit={submit}>
			<DialogFormHeader title="What it can do" />
			<DialogFormBody>
				<DialogDescription className="break-words">
					<code>{model.modelId}</code>
				</DialogDescription>
				{offered.length === 0 ? (
					<Text as="p" size="sm" tone="muted">
						The server lists nothing this model can do, so there's nothing to switch.
					</Text>
				) : (
					<SettingsGroup>
						{offered.map((entry) => {
							const Icon = capabilityIcons[entry.key];
							const on = chosen.includes(entry.key);
							return (
								<SettingsRow
									key={entry.key}
									icon={
										<Text tone="muted" className="shrink-0">
											<Icon aria-hidden />
										</Text>
									}
									label={entry.name}
									sub={<Text id={`${descriptionId}-${entry.key}`}>{entry.description}</Text>}
									trailing={
										<Switch
											checked={on}
											aria-label={entry.name}
											aria-describedby={`${descriptionId}-${entry.key}`}
											onCheckedChange={(next) =>
												setChosen(
													next
														? [...chosen, entry.key]
														: chosen.filter((capability) => capability !== entry.key),
												)
											}
										/>
									}
								/>
							);
						})}
					</SettingsGroup>
				)}
				{actions.updateModel.error && (
					<Alert variant="destructive" className="min-w-0 break-words">
						{failureMessage(actions.updateModel.error)}
					</Alert>
				)}
			</DialogFormBody>
			<DialogFormFooter
				action="Save"
				actionDisabled={actions.updateModel.isPending}
				onCancel={done}
			/>
		</DialogForm>
	);
}
