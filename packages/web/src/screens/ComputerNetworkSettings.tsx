import { ChevronDown, ChevronUp, X } from "@nitric/suga-icons";
import type { ComputerAddedHost, ComputerNetworkSettings } from "@sugabots/contracts";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useComputerNetwork } from "@/lib/computer-providers.ts";
import { failureMessage } from "@/lib/failure.ts";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@/ui/primitives/collapsible.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow, RowFieldLabel, RowInput } from "@/ui/primitives/list-row.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { Text } from "@/ui/primitives/typography.tsx";

/**
 * What every computer may connect to. Allowed hosts only, the trusted
 * hosts every workspace has, and the ones this workspace allowed, and each
 * project or bot adds its own on its Computer page; open, every host. The workspace's blocked
 * hosts are out of every computer's reach, unless the computers are open at a
 * provider that can't block hosts. `modeRow` leads the Network group: the
 * switch between open and allowed hosts only, which is the provider's.
 */
export function ComputerNetworkSection({ modeRow }: { modeRow: ReactNode }) {
	const { settings, addHost, removeHost, blockHost, unblockHost } = useComputerNetwork();
	if (settings.isPending) return null;
	if (settings.isError)
		return <Alert variant="destructive">{failureMessage(settings.error)}</Alert>;
	const changes = [addHost, removeHost, blockHost, unblockHost];
	return (
		<ComputerNetworkGroups
			modeRow={modeRow}
			settings={settings.data}
			pending={changes.some((change) => change.isPending)}
			error={changes.find((change) => change.error)?.error ?? undefined}
			onAdd={(host) => addHost.mutateAsync(host)}
			onRemove={(host) => removeHost.mutate(host)}
			onBlock={(host) => blockHost.mutateAsync(host)}
			onUnblock={(host) => unblockHost.mutate(host)}
		/>
	);
}

export function ComputerNetworkGroups({
	modeRow,
	settings,
	pending,
	error,
	onAdd,
	onRemove,
	onBlock,
	onUnblock,
}: {
	/** The switch between open and allowed hosts only, leading the Network group. */
	modeRow: ReactNode;
	settings: ComputerNetworkSettings;
	pending: boolean;
	error?: unknown;
	onAdd: (host: string) => Promise<unknown>;
	onRemove: (host: string) => void;
	onBlock: (host: string) => Promise<unknown>;
	onUnblock: (host: string) => void;
}) {
	const [showingTrusted, setShowingTrusted] = useState(false);
	const open = settings.mode === "open";
	const approvalNote =
		"Runs started by a webhook or GitHub event ask for approval before each computer command.";
	return (
		<>
			{open ? (
				<SettingsGroup
					label="Network"
					description={approvalNote}
					note={
						settings.blocking
							? "Switching to allowed hosts only keeps your blocked hosts, and the hosts allowed apply again."
							: "This provider can't block hosts, so the blocked hosts don't apply while it's open. They're kept, with the allowed hosts, for if it goes back to allowed hosts only."
					}
				>
					{modeRow}
				</SettingsGroup>
			) : (
				<SettingsGroup
					label="Network"
					description={approvalNote}
					note="Every computer connects to these hosts, and each project or bot adds its own on its Computer page. Blocked hosts still apply. When a bot needs another, it asks in a chat, and someone who manages the project or bot decides."
				>
					{modeRow}
					{settings.addedHosts.map((added) => (
						<AddedHostRow
							key={added.host}
							added={added}
							disabled={pending}
							onRemove={() => onRemove(added.host)}
						/>
					))}
					<AddHostRow label="Allow host" action="Allow" disabled={pending} onAdd={onAdd} />
					<Collapsible open={showingTrusted} onOpenChange={setShowingTrusted}>
						<SettingsRow
							render={<CollapsibleTrigger />}
							label="Trusted hosts"
							sub={`${settings.trustedHosts.length} hosts every workspace reaches: GitHub, package registries and Linux mirrors`}
							trailing={
								<Text tone="muted" className="shrink-0">
									{showingTrusted ? <ChevronUp /> : <ChevronDown />}
								</Text>
							}
						/>
						<CollapsibleContent>
							<ListRow variant="message">
								<Text size="xs" className="wrap-anywhere">
									<code>{settings.trustedHosts.join(", ")}</code>
								</Text>
							</ListRow>
						</CollapsibleContent>
					</Collapsible>
				</SettingsGroup>
			)}
			{settings.blocking && (
				<SettingsGroup
					label="Blocked hosts"
					note={
						open
							? "No computer connects to these, or to their subdomains."
							: "No computer connects to these, whatever its project allows, and bots' requests for them are refused. Blocking a host also keeps out any wildcard that covers it."
					}
				>
					{settings.blockedHosts.map((blocked) => (
						<HostRow
							key={blocked.host}
							host={blocked.host}
							detail={`Blocked by ${blocked.blockedByName ?? "someone who has left"}`}
							action="Unblock"
							disabled={pending}
							onClick={() => onUnblock(blocked.host)}
						/>
					))}
					<AddHostRow label="Block host" action="Block" disabled={pending} onAdd={onBlock} />
				</SettingsGroup>
			)}
			{error !== undefined && <Alert variant="destructive">{failureMessage(error)}</Alert>}
		</>
	);
}

/**
 * A host someone added, and who. Without `onRemove` it can't be removed here.
 * `blockedBy` names the workspace's block that keeps it out anyway.
 */
export function AddedHostRow({
	added,
	blockedBy = null,
	disabled,
	onRemove,
}: {
	added: ComputerAddedHost;
	blockedBy?: string | null;
	disabled: boolean;
	onRemove?: () => void;
}) {
	const by = added.addedByName ?? "someone who has left";
	return (
		<HostRow
			host={added.host}
			detail={
				blockedBy ? `Blocked for the workspace by ${blockedBy}. Added by ${by}` : `Added by ${by}`
			}
			action="Remove"
			disabled={disabled}
			onClick={onRemove}
		/>
	);
}

function HostRow({
	host,
	detail,
	action,
	disabled,
	onClick,
}: {
	host: string;
	detail: string;
	action: "Remove" | "Unblock";
	disabled: boolean;
	onClick?: () => void;
}) {
	return (
		<ListRow>
			<Stack gap={0.5} className="min-w-0 flex-1 wrap-anywhere">
				<Text size="sm">
					<code>{host}</code>
				</Text>
				<Text size="xs" tone="muted">
					{detail}
				</Text>
			</Stack>
			{onClick && (
				<IconButton label={`${action} ${host}`} size="icon" disabled={disabled} onClick={onClick}>
					<X />
				</IconButton>
			)}
		</ListRow>
	);
}

/** A host to type in, and the button that sends it: `action`, such as Add or Block. */
export function AddHostRow({
	label,
	action,
	disabled,
	onAdd,
}: {
	label: string;
	action: string;
	disabled: boolean;
	onAdd: (host: string) => Promise<unknown>;
}) {
	const buttonSize = useButtonSize();
	const id = useId();
	const [draft, setDraft] = useState("");

	async function submit(event: FormEvent) {
		event.preventDefault();
		const host = draft.trim().toLowerCase();
		if (!host || disabled) return;
		try {
			await onAdd(host);
			setDraft("");
		} catch {
			// The group shows the request error. Keep the host available for correction.
		}
	}

	return (
		<ListRow variant="field">
			<form
				className="flex w-full min-w-0 flex-col gap-2 sm:flex-row sm:items-baseline sm:gap-3.5"
				onSubmit={submit}
			>
				<RowFieldLabel htmlFor={id}>{label}</RowFieldLabel>
				<Stack gap={1.5} className="min-w-0 flex-1">
					<Row gap={2}>
						<RowInput
							mono
							id={id}
							aria-describedby={`${id}-example`}
							type="text"
							autoComplete="off"
							autoCapitalize="none"
							spellCheck={false}
							readOnly={disabled}
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							placeholder="api.example.com"
						/>
						<Button
							size={buttonSize}
							type="submit"
							variant="outline"
							disabled={disabled || draft.trim() === ""}
						>
							{action}
						</Button>
					</Row>
					<Text size="xs" tone="muted" id={`${id}-example`}>
						Use <code>*.example.com</code> for subdomains.
					</Text>
				</Stack>
			</form>
		</ListRow>
	);
}
