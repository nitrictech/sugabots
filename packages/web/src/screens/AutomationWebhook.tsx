import {
	AUTOMATIC_DELIVERY_ID,
	type AutomationCurrentSecret,
	DEFAULT_DELIVERY_ID_HEADER,
	MIN_WEBHOOK_SECRET_CHARACTERS,
	WEBHOOK_SECRET_PREFIXES,
	WEBHOOK_SOURCES,
	type WebhookAuth,
	type WebhookAuthKind,
	type WebhookDeliveryIdHeaderInput,
	type WebhookFilterTest,
	type WebhookSource,
	webhookSecretLongEnough,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { Check, Copy, Eye, EyeOff, Webhook } from "lucide-react";
import { type ChangeEvent, type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { client } from "@/api.ts";
import {
	WEBHOOK_ALGORITHM_OPTIONS,
	WEBHOOK_AUTH_OPTIONS,
	WEBHOOK_ENCODING_OPTIONS,
	WEBHOOK_SECRET_LABELS,
	WEBHOOK_SOURCE_LABELS,
	WEBHOOK_SOURCE_NOTES,
	WEBHOOK_SOURCE_SECRET_PLACEHOLDERS,
	type WebhookGenericKind,
	type WebhookSourceChoice,
} from "@/lib/automation-trigger-words.ts";
import {
	type TriggerAddress,
	useAutomationActions,
	useAutomationSecret,
} from "@/lib/automations.ts";
import { failureMessage } from "@/lib/failure.ts";
import { resourcePermissions } from "@/lib/resource-owner.tsx";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { SettingsControlRow, SettingsGroup } from "@/ui/patterns/settings-page.tsx";
import { FieldError } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { RowInput } from "@/ui/primitives/list-row.tsx";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/primitives/select.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { useCommittedDraft } from "@/ui/primitives/use-committed-draft.ts";
import { useCopy } from "@/ui/primitives/use-copy.ts";
import type { PlacedAutomation } from "./AutomationEditor.tsx";
import { FilterGroup } from "./AutomationWebhookFilter.tsx";

/*
 * How a webhook automation checks who calls it: the webhook source it comes from, which
 * needs only that source's signing secret, or, for any
 * other caller, the auth it asks for and what that needs; then its secret.
 */

/** What a webhook starts with until somebody chooses: a signature, which most callers make. */
const DEFAULT_WEBHOOK_AUTH: WebhookAuth = {
	kind: "hmac",
	header: "X-Signature",
	algorithm: "sha256",
	encoding: "hex",
};

/** What each generic kind asks for when it is chosen. */
const AUTH_DEFAULTS: Record<WebhookGenericKind, WebhookAuth> = {
	hmac: DEFAULT_WEBHOOK_AUTH,
	api_key: { kind: "api_key", header: "X-API-Key" },
	bearer: { kind: "bearer" },
	basic: { kind: "basic", username: "sugabots" },
};

function isSource(kind: WebhookAuthKind): kind is WebhookSource {
	return (WEBHOOK_SOURCES as readonly string[]).includes(kind);
}

function chooseWebhookSource(auth: WebhookAuth): WebhookSourceChoice {
	return isSource(auth.kind) ? auth.kind : "generic";
}

/** How the secret looks: a source's format, or the prefix of a kind's own secrets. */
function secretPlaceholder(auth: WebhookAuth): string | undefined {
	if (isSource(auth.kind)) return WEBHOOK_SOURCE_SECRET_PLACEHOLDERS[auth.kind];
	const prefix = WEBHOOK_SECRET_PREFIXES[auth.kind];
	return prefix === "" ? undefined : `${prefix}…`;
}

function secretLabel(auth: WebhookAuth): string {
	return isSource(auth.kind) ? "Signing secret" : WEBHOOK_SECRET_LABELS[auth.kind];
}

/** A webhook automation being made: how it will check callers, and its secret. */
export interface WebhookDraft {
	auth: WebhookAuth;
	deliveryIdHeader: WebhookDeliveryIdHeaderInput;
	/** Blank for none, so the address alone runs it. */
	secret: string;
	/** What a call must meet to run it; none runs every call. */
	filter: readonly WebhookFilterTest[];
}

export const NEW_WEBHOOK: WebhookDraft = {
	auth: DEFAULT_WEBHOOK_AUTH,
	deliveryIdHeader: DEFAULT_DELIVERY_ID_HEADER,
	secret: "",
	filter: [],
};

/**
 * Whether a secret can be saved for `auth`: a source's, however long the
 * source made it; one made up for a generic webhook, long enough to be hard
 * to guess; or none, left empty.
 */
export function secretReady(auth: WebhookAuth, secret: string): boolean {
	const trimmed = secret.trim();
	return trimmed === "" || webhookSecretLongEnough(auth.kind, trimmed);
}

/** Why a secret made up for a generic webhook cannot be saved yet. */
export const SECRET_TOO_SHORT_NOTE = `A secret needs at least ${MIN_WEBHOOK_SECRET_CHARACTERS} characters.`;

/** What the note under a webhook says for an automation without a secret. */
export const NO_SECRET_NOTE =
	"With no secret, anyone who has the address can run it. Add one so only the caller you expect can.";

/** What a caller must do to be let in, for the note under the webhook's rows. */
export function authNote(auth: WebhookAuth): string {
	switch (auth.kind) {
		case "github":
		case "stripe":
		case "slack":
		case "linear":
			return WEBHOOK_SOURCE_NOTES[auth.kind];
		case "hmac":
			return `Sign the raw request body with the secret using HMAC ${findOptionLabel(WEBHOOK_ALGORITHM_OPTIONS, auth.algorithm)}, and send the digest in ${auth.header}, written in ${findOptionLabel(WEBHOOK_ENCODING_OPTIONS, auth.encoding).toLowerCase()}. Keep signed requests private. A captured request can be sent again.`;
		case "api_key":
			return `Send the key in the ${auth.header} header.`;
		case "bearer":
			return "Send the token in the Authorization header as Bearer.";
		case "basic":
			return "Send the username and password with HTTP Basic auth.";
	}
}

/**
 * The webhook groups of an automation being made: where it comes from, then its
 * auth and secret, under `note`.
 */
export function NewWebhookGroups({
	draft,
	note,
	onChange,
	onFilterEditingChange,
}: {
	draft: WebhookDraft;
	note: ReactNode;
	onChange: (draft: WebhookDraft) => void;
	onFilterEditingChange: (editing: boolean) => void;
}) {
	const changeAuth = (auth: WebhookAuth) => onChange({ ...draft, auth });
	const secretError = secretReady(draft.auth, draft.secret) ? undefined : SECRET_TOO_SHORT_NOTE;
	return (
		<>
			<SettingsGroup>
				<SettingsControlRow label="Address">
					<Text size="sm" tone="muted">
						Made when you create it
					</Text>
				</SettingsControlRow>
				<SourceRow auth={draft.auth} onChange={changeAuth} />
			</SettingsGroup>
			<SettingsGroup note={secretError ? undefined : note}>
				<AuthRows
					auth={draft.auth}
					onChange={changeAuth}
					deliveryIdHeader={draft.deliveryIdHeader}
					onChangeDeliveryIdHeader={async (deliveryIdHeader) =>
						onChange({ ...draft, deliveryIdHeader })
					}
				/>
				<SecretField
					auth={draft.auth}
					error={secretError}
					field={{
						value: draft.secret,
						onChange: (event) => onChange({ ...draft, secret: event.currentTarget.value }),
					}}
				/>
			</SettingsGroup>
			<FilterGroup
				filter={draft.filter}
				onEditingChange={onFilterEditingChange}
				onChange={async (filter) => onChange({ ...draft, filter })}
			/>
		</>
	);
}

/**
 * An existing webhook trigger's groups: its address and where it comes from,
 * then its auth and delivery id header, which save as they change, and its secret, under a note of
 * what a caller must send, or, while it has no secret, that nothing is asked
 * of them, and its filter, whose tests are saved explicitly.
 */
export function WebhookGroups({
	placed,
	triggerId,
	auth,
	filter,
	onChangeAuth,
	deliveryIdHeader,
	savingDeliveryId,
	onChangeDeliveryIdHeader,
	onChangeFilter,
}: {
	placed: PlacedAutomation;
	triggerId: string;
	auth: WebhookAuth;
	filter: readonly WebhookFilterTest[];
	onChangeAuth: (auth: WebhookAuth) => void;
	deliveryIdHeader: string | null | undefined;
	savingDeliveryId: boolean;
	onChangeDeliveryIdHeader: (deliveryIdHeader: WebhookDeliveryIdHeaderInput) => Promise<unknown>;
	onChangeFilter: (filter: WebhookFilterTest[]) => Promise<unknown>;
}) {
	const { automation, owner } = placed;
	const canManage = resourcePermissions(owner).manageAutomations;
	const address = { projectId: automation.projectId, automationId: automation.id, triggerId };
	const { data: currentSecret, error } = useAutomationSecret({ ...address, canManage });
	const restrictedNote =
		isApiFailure(error) && error.error?._tag === "WebhookSecretRestricted"
			? error.error.userMessage
			: undefined;
	const saved = restrictedNote === undefined ? currentSecret : { kind: "none" as const };
	const url = webhookAddress(triggerId);
	const addressCopy = useCopy("Copy address");
	return (
		<>
			<SettingsGroup>
				<SettingsControlRow label="Address" stackOnPhone>
					<Row gap={2} className="min-w-0 flex-1">
						<Text size="xs" className="min-w-0 flex-1 wrap-anywhere">
							<code>{url}</code>
						</Text>
						<IconButton
							label={addressCopy.label}
							size="icon"
							onClick={() => void addressCopy.copy(url)}
						>
							{addressCopy.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
						</IconButton>
					</Row>
				</SettingsControlRow>
				<SourceRow
					auth={auth}
					disabled={canManage && (saved === undefined || saved.kind === "legacy")}
					onChange={onChangeAuth}
				/>
			</SettingsGroup>
			{canManage && saved ? (
				// Keyed by the saved secret, so the field starts again from a newly saved one.
				<SecretGroup
					key={saved.kind === "set" ? saved.secret : saved.kind}
					address={address}
					auth={auth}
					onChangeAuth={onChangeAuth}
					deliveryIdHeader={
						deliveryIdHeader === undefined ? AUTOMATIC_DELIVERY_ID : deliveryIdHeader
					}
					savingDeliveryId={savingDeliveryId}
					onChangeDeliveryIdHeader={onChangeDeliveryIdHeader}
					saved={saved}
					restrictedNote={restrictedNote}
				/>
			) : (
				<SettingsGroup note={authNote(auth)}>
					<AuthRows
						auth={auth}
						authChangeDisabled={canManage}
						onChange={onChangeAuth}
						deliveryIdHeader={
							deliveryIdHeader === undefined ? AUTOMATIC_DELIVERY_ID : deliveryIdHeader
						}
						savingDeliveryId={savingDeliveryId}
						onChangeDeliveryIdHeader={onChangeDeliveryIdHeader}
					/>
					<SettingsControlRow label={secretLabel(auth)} stackOnPhone>
						<Text
							role={canManage ? "status" : undefined}
							size="sm"
							tone={canManage && error ? "destructive" : "muted"}
							className="wrap-anywhere"
						>
							{canManage
								? error
									? failureMessage(error)
									: "Loading…"
								: "Set by members who manage automations"}
						</Text>
					</SettingsControlRow>
				</SettingsGroup>
			)}
			<FilterGroup filter={filter} onChange={onChangeFilter} />
		</>
	);
}

function webhookAddress(triggerId: string): string {
	return client.urls.webhooks.trigger({ params: { triggerId } });
}

/**
 * For a generic webhook, the auth to ask callers for and what it needs, then
 * the header that names each delivery, which a known source needs no say in.
 */
function AuthRows({
	auth,
	authChangeDisabled,
	onChange,
	deliveryIdHeader,
	savingDeliveryId,
	onChangeDeliveryIdHeader,
}: {
	auth: WebhookAuth;
	authChangeDisabled?: boolean;
	onChange: (auth: WebhookAuth) => void;
	deliveryIdHeader: WebhookDeliveryIdHeaderInput;
	savingDeliveryId?: boolean;
	onChangeDeliveryIdHeader: (deliveryIdHeader: WebhookDeliveryIdHeaderInput) => Promise<unknown>;
}) {
	return (
		<>
			{!isSource(auth.kind) && (
				<SelectRow
					label="Auth"
					options={WEBHOOK_AUTH_OPTIONS}
					value={auth.kind}
					disabled={authChangeDisabled}
					onChange={(kind) => onChange(AUTH_DEFAULTS[kind])}
				/>
			)}
			{(auth.kind === "hmac" || auth.kind === "api_key") && (
				<CommittedFieldRow
					key={auth.header}
					label="Header"
					value={auth.header}
					placeholder={auth.kind === "hmac" ? "X-Signature" : "X-API-Key"}
					onCommit={(header) => onChange({ ...auth, header })}
				/>
			)}
			{auth.kind === "hmac" && (
				<>
					<SelectRow
						label="Algorithm"
						options={WEBHOOK_ALGORITHM_OPTIONS}
						value={auth.algorithm}
						onChange={(algorithm) => onChange({ ...auth, algorithm })}
					/>
					<SelectRow
						label="Encoding"
						options={WEBHOOK_ENCODING_OPTIONS}
						value={auth.encoding}
						onChange={(encoding) => onChange({ ...auth, encoding })}
					/>
				</>
			)}
			{auth.kind === "basic" && (
				<CommittedFieldRow
					key={auth.username}
					label="Username"
					value={auth.username}
					placeholder="sugabots"
					onCommit={(username) => onChange({ ...auth, username })}
				/>
			)}
			<DeliveryIdRows
				knownSource={isSource(auth.kind)}
				deliveryIdHeader={deliveryIdHeader}
				pending={savingDeliveryId}
				onChange={onChangeDeliveryIdHeader}
			/>
		</>
	);
}

const AUTOMATIC_DELIVERY_ID_OPTION = { value: "automatic", label: "Automatic detection" } as const;
const GENERIC_DELIVERY_ID_OPTIONS = [
	AUTOMATIC_DELIVERY_ID_OPTION,
	{ value: "header", label: "Use a header" },
	{ value: "none", label: "Every call runs" },
] as const;
const SOURCE_DELIVERY_ID_OPTIONS = [
	AUTOMATIC_DELIVERY_ID_OPTION,
	{ value: "none", label: "Use the source’s delivery ID" },
] as const;

function DeliveryIdRows({
	knownSource,
	deliveryIdHeader,
	pending,
	onChange,
}: {
	knownSource: boolean;
	deliveryIdHeader: WebhookDeliveryIdHeaderInput;
	pending?: boolean;
	onChange: (deliveryIdHeader: WebhookDeliveryIdHeaderInput) => Promise<unknown>;
}) {
	const header = typeof deliveryIdHeader === "string" ? deliveryIdHeader : null;
	const choice =
		deliveryIdHeader !== null && header === null
			? "automatic"
			: knownSource || header === null
				? "none"
				: "header";
	return (
		<>
			<SelectRow
				label="Delivery ID"
				stackOnPhone
				value={choice}
				options={knownSource ? SOURCE_DELIVERY_ID_OPTIONS : GENERIC_DELIVERY_ID_OPTIONS}
				disabled={pending}
				onChange={(next) => {
					const result = onChange(
						next === "automatic"
							? AUTOMATIC_DELIVERY_ID
							: next === "header"
								? DEFAULT_DELIVERY_ID_HEADER
								: null,
					);
					void result.catch(() => {});
				}}
			/>
			{!knownSource && header !== null && (
				<CommittedFieldRow
					key={header}
					label="Delivery ID header"
					value={header}
					placeholder={DEFAULT_DELIVERY_ID_HEADER}
					allowEmpty
					pending={pending}
					onCommit={(value) => onChange(value === "" ? null : value)}
				/>
			)}
		</>
	);
}

const SOURCE_OPTIONS = (Object.keys(WEBHOOK_SOURCE_LABELS) as WebhookSourceChoice[]).map(
	(source) => ({
		value: source,
		label: WEBHOOK_SOURCE_LABELS[source],
	}),
);

/** Where the webhook comes from: a known source, each with its logo, or Generic for any other caller. */
function SourceRow({
	auth,
	disabled,
	onChange,
}: {
	auth: WebhookAuth;
	disabled?: boolean;
	onChange: (auth: WebhookAuth) => void;
}) {
	return (
		<SelectRow
			label="Source"
			options={SOURCE_OPTIONS}
			value={chooseWebhookSource(auth)}
			mark={(source) => <SourceMark source={source} />}
			disabled={disabled}
			onChange={(source) =>
				onChange(source === "generic" ? DEFAULT_WEBHOOK_AUTH : { kind: source })
			}
		/>
	);
}

/** A source's logo, or a webhook's for Generic. */
function SourceMark({ source }: { source: WebhookSourceChoice }) {
	if (source !== "generic") {
		return <ConnectorMark markId={source} name={WEBHOOK_SOURCE_LABELS[source]} size="md" />;
	}
	return <Webhook aria-hidden />;
}

function findOptionLabel<Value extends string>(
	options: readonly { value: Value; label: string }[],
	value: Value,
): string {
	return options.find((option) => option.value === value)?.label ?? value;
}

/**
 * A short field, such as a header's name, that commits trimmed when you leave
 * it or press Enter. Escape, or leaving it unchanged, puts it back, as does
 * leaving it blank unless `allowEmpty`.
 * Keyed by its value where it is used, so a value changed elsewhere replaces
 * what was typed.
 */
function CommittedFieldRow({
	label,
	value,
	placeholder,
	allowEmpty = false,
	pending,
	onCommit,
}: {
	label: string;
	value: string;
	placeholder: string;
	allowEmpty?: boolean;
	pending?: boolean;
	onCommit: (value: string) => unknown;
}) {
	const { fieldProps } = useCommittedDraft(value, onCommit, { allowEmpty, pending });
	const id = useId();
	return (
		<SettingsControlRow label={label} htmlFor={id} stackOnPhone>
			<RowInput
				mono
				id={id}
				{...fieldProps}
				disabled={pending}
				autoComplete="off"
				spellCheck={false}
				placeholder={placeholder}
			/>
		</SettingsControlRow>
	);
}

/**
 * An existing automation's auth and secret, for someone who manages automations.
 * The secret's field starts with the saved secret, hidden until Show, or blank
 * when there is none. What is typed saves when the field is left or Enter is pressed, and
 * Escape puts the saved one back. Leaving it blank removes a shown secret, so
 * the address alone runs the automation.
 */
function SecretGroup({
	address,
	auth,
	onChangeAuth,
	deliveryIdHeader,
	savingDeliveryId,
	onChangeDeliveryIdHeader,
	saved,
	restrictedNote,
}: {
	address: TriggerAddress;
	auth: WebhookAuth;
	onChangeAuth: (auth: WebhookAuth) => void;
	deliveryIdHeader: WebhookDeliveryIdHeaderInput;
	savingDeliveryId: boolean;
	onChangeDeliveryIdHeader: (deliveryIdHeader: WebhookDeliveryIdHeaderInput) => Promise<unknown>;
	saved: AutomationCurrentSecret;
	restrictedNote?: string;
}) {
	const actions = useAutomationActions();
	const savedSecret = saved.kind === "set" ? saved.secret : "";
	const { draft, fieldProps } = useCommittedDraft(
		savedSecret,
		(secret) => {
			// One too short stays in the field, with the note saying why, until it is long enough.
			if (!secretReady(auth, secret)) return;
			actions.rotateSecret.mutate({ ...address, secret: secret === "" ? null : secret });
		},
		{ allowEmpty: true },
	);

	return (
		<SettingsGroup
			note={
				restrictedNote ??
				(saved.kind === "legacy"
					? "Your existing token still works. Enter a new token before changing Auth or Source."
					: saved.kind === "set"
						? authNote(auth)
						: NO_SECRET_NOTE)
			}
		>
			<AuthRows
				auth={auth}
				authChangeDisabled={saved.kind === "legacy"}
				onChange={onChangeAuth}
				deliveryIdHeader={deliveryIdHeader}
				savingDeliveryId={savingDeliveryId}
				onChangeDeliveryIdHeader={onChangeDeliveryIdHeader}
			/>
			<SecretField
				auth={auth}
				field={fieldProps}
				error={
					actions.rotateSecret.error
						? failureMessage(actions.rotateSecret.error)
						: secretReady(auth, draft)
							? undefined
							: SECRET_TOO_SHORT_NOTE
				}
			/>
		</SettingsGroup>
	);
}

/**
 * A secret as a field, typed or pasted in, such as the signing secret a
 * webhook source made. It shows hidden until Show, and can be copied. `field` is
 * spread onto the input: its value and how it changes, and for a saved
 * secret, `useCommittedDraft`'s saving when it is left.
 */
function SecretField({
	auth,
	field,
	error,
}: {
	auth: WebhookAuth;
	field: {
		value: string;
		onChange: (event: ChangeEvent<HTMLInputElement>) => void;
		onBlur?: () => void;
		onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
	};
	error?: string;
}) {
	const id = useId();
	const validationMessageId = useId();
	const [shown, setShown] = useState(false);
	const label = secretLabel(auth);
	const secretCopy = useCopy(`Copy ${label.toLowerCase()}`);
	return (
		<SettingsControlRow label={label} htmlFor={id} stackOnPhone>
			<Stack gap={1.5} className="min-w-0 flex-1">
				<Row gap={1.5}>
					<RowInput
						mono
						id={id}
						type={shown ? "text" : "password"}
						aria-invalid={!!error}
						aria-describedby={error ? validationMessageId : undefined}
						{...field}
						autoComplete="off"
						spellCheck={false}
						placeholder={secretPlaceholder(auth)}
					/>
					{field.value !== "" && (
						<>
							<IconButton
								label={shown ? "Hide" : "Show"}
								size="icon"
								onClick={() => setShown(!shown)}
							>
								{shown ? <EyeOff /> : <Eye />}
							</IconButton>
							<IconButton
								label={secretCopy.label}
								onClick={() => void secretCopy.copy(field.value.trim())}
								size="icon"
							>
								{secretCopy.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
							</IconButton>
						</>
					)}
				</Row>
				<FieldError id={validationMessageId}>{error}</FieldError>
			</Stack>
		</SettingsControlRow>
	);
}

/**
 * A field row whose value is picked from a list. `mark` draws an icon beside
 * the value and each option.
 */
function SelectRow<Value extends string>({
	label,
	options,
	value,
	mark,
	stackOnPhone,
	disabled,
	onChange,
}: {
	label: string;
	options: readonly { value: Value; label: string }[];
	value: Value;
	mark?: (value: Value) => ReactNode;
	stackOnPhone?: boolean;
	disabled?: boolean;
	onChange: (value: Value) => void;
}) {
	const labelOf = (one: Value) => options.find((option) => option.value === one)?.label ?? one;
	return (
		<SettingsControlRow label={label} stackOnPhone={stackOnPhone}>
			<Select
				value={value}
				itemToStringLabel={labelOf}
				disabled={disabled}
				onValueChange={(picked) => picked !== null && picked !== value && onChange(picked)}
			>
				{/* A list opener is named, not read out, so its name carries the value it shows. */}
				<SelectTrigger aria-label={`${label}: ${labelOf(value)}`} className="w-full min-w-0">
					<SelectValue>
						{(shown: Value) => (
							<>
								{mark?.(shown)}
								{labelOf(shown)}
							</>
						)}
					</SelectValue>
				</SelectTrigger>
				<SelectContent alignItemWithTrigger={false} align="end">
					{options.map((option) => (
						<SelectItem key={option.value} value={option.value}>
							{mark?.(option.value)}
							{option.label}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</SettingsControlRow>
	);
}
