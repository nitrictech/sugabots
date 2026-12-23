import { Check, Copy, Webhook } from "@nitric/suga-icons";
import {
	AUTOMATIC_DELIVERY_ID,
	type AutomationTrigger,
	type AutomationWriteResult,
	DEFAULT_DELIVERY_ID_HEADER,
	MIN_WEBHOOK_SECRET_CHARACTERS,
	WEBHOOK_SECRET_PREFIXES,
	WEBHOOK_SOURCES,
	type WebhookAuth,
	type WebhookAuthKind,
	type WebhookDeliveryIdHeaderInput,
	type WebhookFilterTest,
	type WebhookSecretInput,
	type WebhookSource,
	webhookSecretLongEnough,
} from "@sugabots/contracts";
import { useId, useState } from "react";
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
import type { useAutomationActions } from "@/lib/automations.ts";
import { failureMessage } from "@/lib/failure.ts";
import { resourcePermissions } from "@/lib/resource-owner.tsx";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { DeleteDialog } from "@/ui/patterns/delete-dialog.tsx";
import {
	DialogForm,
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
} from "@/ui/patterns/dialog-form.tsx";
import {
	SettingsControlRow,
	SettingsGroup,
	SettingsSelectRow,
} from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { FieldError } from "@/ui/primitives/field.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { RowInput } from "@/ui/primitives/list-row.tsx";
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

function suppliesSecret(auth: WebhookAuth) {
	return auth.kind === "stripe" || auth.kind === "slack" || auth.kind === "linear";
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
	secret: WebhookSecretInput;
	/** What a call must meet to run it; none runs every call. */
	filter: readonly WebhookFilterTest[];
}

export const NEW_WEBHOOK: WebhookDraft = {
	auth: DEFAULT_WEBHOOK_AUTH,
	deliveryIdHeader: DEFAULT_DELIVERY_ID_HEADER,
	secret: "",
	filter: [],
};

const SECRET_TOO_SHORT_NOTE = `A secret needs at least ${MIN_WEBHOOK_SECRET_CHARACTERS} characters.`;
const NO_SECRET_NOTE =
	"No authentication. Anyone with the address can start runs, incur costs and use tools set to Allow without asking you.";

export function secretError({ auth, secret }: Pick<WebhookDraft, "auth" | "secret">) {
	if (typeof secret !== "string" || secret.trim() === "") return;
	return webhookSecretLongEnough(auth.kind, secret) ? undefined : SECRET_TOO_SHORT_NOTE;
}

/** What a caller must do to be let in, for the note under the webhook's rows. */
function authNote(auth: WebhookAuth): string {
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

/** A new webhook generates a secret unless the editor supplies one or confirms No authentication. */
export function NewWebhookGroups({
	draft,
	onChange,
	onFilterEditingChange,
}: {
	draft: WebhookDraft;
	onChange: (draft: WebhookDraft) => void;
	onFilterEditingChange: (editing: boolean) => void;
}) {
	const changeAuth = (auth: WebhookAuth) =>
		onChange({ ...draft, auth, secret: typeof draft.secret === "string" ? draft.secret : "" });
	const unsigned = typeof draft.secret !== "string";
	const error = secretError(draft);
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
			<SettingsGroup note={unsigned ? NO_SECRET_NOTE : authNote(draft.auth)}>
				<AuthRows
					auth={draft.auth}
					onChange={changeAuth}
					deliveryIdHeader={draft.deliveryIdHeader}
					onChangeDeliveryIdHeader={async (deliveryIdHeader) =>
						onChange({ ...draft, deliveryIdHeader })
					}
				/>
				{typeof draft.secret === "string" ? (
					<>
						<SecretField
							auth={draft.auth}
							value={draft.secret}
							error={error}
							onChange={(secret) => onChange({ ...draft, secret })}
						/>
						{draft.secret.trim() === "" && (
							<SettingsControlRow label="Secret">
								<Text size="sm" tone="muted">
									{suppliesSecret(draft.auth)
										? "If you need the address first, save now and replace the generated secret with the source’s signing secret before sending calls."
										: "Leave blank to generate a secret. Copy it when you save. It won’t be shown again."}
								</Text>
							</SettingsControlRow>
						)}
						<NoAuthentication
							onConfirm={() => onChange({ ...draft, secret: { kind: "noAuthentication" } })}
						/>
					</>
				) : (
					<SettingsControlRow label="No authentication">
						<Button
							type="button"
							variant="secondary"
							onClick={() => onChange({ ...draft, secret: "" })}
						>
							Require authentication
						</Button>
					</SettingsControlRow>
				)}
			</SettingsGroup>
			<FilterGroup
				filter={draft.filter}
				onEditingChange={onFilterEditingChange}
				onChange={async (filter) => onChange({ ...draft, filter })}
			/>
		</>
	);
}

/** Webhook settings only report whether a secret is set. */
export function WebhookGroups({
	placed,
	triggerId,
	secretStatus,
	rotateSecret,
	showSecrets,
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
	rotateSecret: ReturnType<typeof useAutomationActions>["rotateSecret"];
	showSecrets: ReturnType<typeof useGeneratedSecrets>["show"];
	secretStatus: Extract<AutomationTrigger, { kind: "webhook" }>["secretStatus"];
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
	const legacy = secretStatus === "legacy";
	const [editing, setEditing] = useState(false);
	const [draft, setDraft] = useState("");
	const signed = secretStatus !== "none";
	const action = signed ? "Replace secret" : "Set secret";

	const pending = rotateSecret.isPending;
	const value = draft.trim();
	const error = secretError({ auth, secret: value });
	function closeEditor() {
		setEditing(false);
		setDraft("");
		rotateSecret.reset();
	}
	function replace(secret?: WebhookSecretInput) {
		rotateSecret.mutate(
			{ ...address, secret },
			{
				onSuccess: (result) => {
					closeEditor();
					if (result.secret) showSecrets([{ triggerId, secret: result.secret }]);
				},
			},
		);
	}
	return (
		<>
			<SettingsGroup>
				<CopyRow label="Address" value={webhookAddress(triggerId)} />
				<SourceRow auth={auth} disabled={!canManage || legacy || pending} onChange={onChangeAuth} />
			</SettingsGroup>
			<SettingsGroup
				note={
					secretStatus === "none"
						? NO_SECRET_NOTE
						: legacy
							? "Replace the existing secret before changing Auth or Source."
							: authNote(auth)
				}
			>
				<AuthRows
					auth={auth}
					authChangeDisabled={!canManage || legacy || pending}
					onChange={onChangeAuth}
					deliveryIdHeader={
						deliveryIdHeader === undefined ? AUTOMATIC_DELIVERY_ID : deliveryIdHeader
					}
					savingDeliveryId={savingDeliveryId}
					onChangeDeliveryIdHeader={onChangeDeliveryIdHeader}
				/>
				{canManage && (
					<SettingsControlRow label={signed ? "Secret saved" : "No authentication"} stackOnPhone>
						<Row wrap gap={2}>
							<Button
								type="button"
								variant="secondary"
								disabled={pending || savingDeliveryId}
								onClick={() => {
									rotateSecret.reset();
									setEditing(true);
								}}
							>
								{action}
							</Button>
							{signed && (
								<NoAuthentication
									disabled={pending || savingDeliveryId}
									onConfirm={() => replace({ kind: "noAuthentication" })}
								/>
							)}
						</Row>
					</SettingsControlRow>
				)}
			</SettingsGroup>
			{!editing && rotateSecret.error && (
				<Alert variant="destructive">{failureMessage(rotateSecret.error)}</Alert>
			)}
			<Dialog
				open={editing}
				onOpenChange={(open) => {
					if (!open && !pending) closeEditor();
				}}
			>
				<DialogForm
					onSubmit={(event) => {
						event.preventDefault();
						if (value && !pending && !error) replace(value);
					}}
				>
					<DialogFormHeader title={action} />
					<DialogFormBody>
						{signed && (
							<Text size="sm">
								The old secret will stop working immediately. Update the service that calls this
								webhook to use the new secret.
							</Text>
						)}
						<SettingsGroup note={authNote(auth)}>
							<SecretField
								auth={auth}
								value={draft}
								onChange={(next) => {
									if (rotateSecret.error) rotateSecret.reset();
									setDraft(next);
								}}
								disabled={pending}
								error={
									error ?? (rotateSecret.error ? failureMessage(rotateSecret.error) : undefined)
								}
							/>
						</SettingsGroup>
					</DialogFormBody>
					<DialogFormFooter
						action="Save secret"
						actionDisabled={pending || !!error || !value}
						cancelDisabled={pending}
						beside={
							!suppliesSecret(auth) &&
							!value && (
								<Button
									type="button"
									variant="secondary"
									disabled={pending}
									onClick={() => replace()}
								>
									Generate secret
								</Button>
							)
						}
					/>
				</DialogForm>
			</Dialog>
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
				<SettingsSelectRow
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
					<SettingsSelectRow
						label="Algorithm"
						options={WEBHOOK_ALGORITHM_OPTIONS}
						value={auth.algorithm}
						onChange={(algorithm) => onChange({ ...auth, algorithm })}
					/>
					<SettingsSelectRow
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
			<SettingsSelectRow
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
		<SettingsSelectRow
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

/** Confirm before discarding a secret or creating a webhook anyone can call. */
function NoAuthentication({ disabled, onConfirm }: { disabled?: boolean; onConfirm: () => void }) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button type="button" variant="ghost" disabled={disabled} onClick={() => setOpen(true)}>
				No authentication
			</Button>
			<DeleteDialog
				open={open}
				onOpenChange={setOpen}
				title="Allow requests without authentication?"
				description={NO_SECRET_NOTE}
				confirmLabel="Use no authentication"
				pending={false}
				onDelete={() => {
					setOpen(false);
					onConfirm();
				}}
			/>
		</>
	);
}

function SecretField({
	auth,
	value,
	onChange,
	disabled,
	error,
}: {
	auth: WebhookAuth;
	value: string;
	onChange: (value: string) => void;
	disabled?: boolean;
	error?: string;
}) {
	const id = useId();
	const validationMessageId = useId();
	return (
		<SettingsControlRow label={secretLabel(auth)} htmlFor={id} stackOnPhone>
			<Stack gap={1.5} className="min-w-0 flex-1">
				<RowInput
					mono
					id={id}
					type="password"
					aria-invalid={!!error}
					aria-describedby={error ? validationMessageId : undefined}
					value={value}
					onChange={(event) => onChange(event.currentTarget.value)}
					disabled={disabled}
					autoComplete="new-password"
					spellCheck={false}
					placeholder={secretPlaceholder(auth)}
				/>
				<FieldError id={validationMessageId}>{error}</FieldError>
			</Stack>
		</SettingsControlRow>
	);
}

type GeneratedSecrets = AutomationWriteResult["secrets"];

/** Show all secrets from a single write before navigating away, including copies with several webhooks. */
export function useGeneratedSecrets() {
	const [shown, setShown] = useState<{ secrets: GeneratedSecrets; done?: () => void }>();
	function show(secrets: GeneratedSecrets, done?: () => void) {
		if (!secrets.length) return done?.();
		setShown({ secrets, done });
	}
	function close() {
		setShown(undefined);
		shown?.done?.();
	}
	const dialog = shown && (
		<Dialog open disablePointerDismissal>
			<DialogForm
				onSubmit={(event) => {
					event.preventDefault();
					close();
				}}
			>
				<DialogFormHeader
					title={
						shown.secrets.length === 1
							? "Copy your webhook secret now"
							: "Copy your webhook secrets now"
					}
				/>
				<DialogFormBody>
					<Text size="sm">
						You won’t see these values again. If the service supplies its own signing secret,
						register the address and replace the generated secret before sending calls.
					</Text>
					{shown.secrets.map(({ triggerId, secret }) => (
						<SettingsGroup key={triggerId}>
							<CopyRow label="Address" value={webhookAddress(triggerId)} />
							<CopyRow label="Secret" value={secret} />
						</SettingsGroup>
					))}
				</DialogFormBody>
				<DialogFormFooter action="Done" cancel={false} />
			</DialogForm>
		</Dialog>
	);
	return { show, dialog };
}

function CopyRow({ label, value }: { label: string; value: string }) {
	const copy = useCopy(`Copy ${label.toLowerCase()}`);
	return (
		<SettingsControlRow label={label} stackOnPhone>
			<Row gap={2} className="min-w-0 flex-1">
				<Text size="xs" className="min-w-0 flex-1 wrap-anywhere">
					<code>{value}</code>
				</Text>
				<IconButton label={copy.label} size="icon" onClick={() => void copy.copy(value)}>
					{copy.copied ? <Check aria-hidden /> : <Copy aria-hidden />}
				</IconButton>
			</Row>
		</SettingsControlRow>
	);
}
