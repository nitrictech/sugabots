import type { BlockedHost, ComputerAddedHost, ComputerNetworkSettings } from "@sugabots/contracts";
import { X } from "lucide-react";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import { useComputerNetwork } from "@/lib/computer-providers.ts";
import { failureMessage } from "@/lib/failure.ts";
import { SettingsControlRow, SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { Input } from "@/ui/primitives/input.tsx";

/**
 * What every computer may connect to. Allowed hosts only, the trusted
 * hosts every workspace has, and the ones this workspace allowed, and each
 * project or bot adds its own on its Computer page; open, every host. The workspace's blocked
 * hosts are out of every computer's reach, unless the computers are open at a
 * provider that can't block hosts. `modeRow` leads the Network group: the
 * switch between open and allowed hosts only, which is the provider's.
 */
export function ComputerNetworkSection({
	headingLevel,
	modeRow,
}: {
	headingLevel: 2 | 3;
	modeRow: ReactNode;
}) {
	const { settings, addHost, removeHost, blockHost, unblockHost } = useComputerNetwork();
	if (settings.isPending) return null;
	if (settings.isError)
		return <Alert variant="destructive">{failureMessage(settings.error)}</Alert>;
	const changes = [addHost, removeHost, blockHost, unblockHost];
	return (
		<ComputerNetworkGroups
			headingLevel={headingLevel}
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
	headingLevel,
	modeRow,
	settings,
	pending,
	error,
	onAdd,
	onRemove,
	onBlock,
	onUnblock,
}: {
	headingLevel: 2 | 3;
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
					headingLevel={headingLevel}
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
					headingLevel={headingLevel}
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
					<SettingsRow
						label="Trusted hosts"
						sub={
							showingTrusted
								? settings.trustedHosts.join(", ")
								: `${settings.trustedHosts.length} hosts every workspace reaches: GitHub, package registries and Linux mirrors`
						}
						chevron={!showingTrusted}
						onClick={() => setShowingTrusted((showing) => !showing)}
					/>
				</SettingsGroup>
			)}
			{settings.blocking && (
				<SettingsGroup
					headingLevel={headingLevel}
					label="Blocked hosts"
					note={
						open
							? "No computer connects to these, or to their subdomains."
							: "No computer connects to these, whatever its project allows, and bots' requests for them are refused. Blocking a host also keeps out any wildcard that covers it."
					}
				>
					{settings.blockedHosts.map((blocked) => (
						<BlockedHostRow
							key={blocked.host}
							blocked={blocked}
							disabled={pending}
							onUnblock={() => onUnblock(blocked.host)}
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
		<SettingsRow
			label={<span className="font-mono text-xs">{added.host}</span>}
			sub={
				blockedBy ? `Blocked for the workspace by ${blockedBy}. Added by ${by}` : `Added by ${by}`
			}
			trailing={
				onRemove && (
					<IconButton label={`Remove ${added.host}`} disabled={disabled} onClick={onRemove}>
						<X size={16} />
					</IconButton>
				)
			}
		/>
	);
}

function BlockedHostRow({
	blocked,
	disabled,
	onUnblock,
}: {
	blocked: BlockedHost;
	disabled: boolean;
	onUnblock: () => void;
}) {
	return (
		<SettingsRow
			label={<span className="font-mono text-xs">{blocked.host}</span>}
			sub={`Blocked by ${blocked.blockedByName ?? "someone who has left"}`}
			trailing={
				<IconButton label={`Unblock ${blocked.host}`} disabled={disabled} onClick={onUnblock}>
					<X size={16} />
				</IconButton>
			}
		/>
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
	const id = useId();
	const [draft, setDraft] = useState("");

	function submit(event: FormEvent) {
		event.preventDefault();
		const host = draft.trim().toLowerCase();
		if (!host) return;
		void onAdd(host).then(() => setDraft(""));
	}

	return (
		<form onSubmit={submit}>
			<SettingsControlRow label={label} htmlFor={id}>
				<Input
					id={id}
					type="text"
					autoComplete="off"
					spellCheck={false}
					value={draft}
					onChange={(event) => setDraft(event.target.value)}
					placeholder="api.example.com or *.example.com"
					className="flex-1 font-mono"
				/>
				<Button type="submit" variant="link" size="xs" disabled={disabled || draft.trim() === ""}>
					{action}
				</Button>
			</SettingsControlRow>
		</form>
	);
}
