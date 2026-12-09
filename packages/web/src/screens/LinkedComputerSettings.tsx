import type { LinkedComputer } from "@sugabots/contracts/linked-computers";
import { X } from "lucide-react";
import { useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { useForgetLinkedComputer, useLinkedComputers } from "@/lib/linked-computers.ts";
import { formatTimeAfterVerb } from "@/lib/list-time.ts";
import { DeleteDialog } from "@/ui/delete-dialog.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { SettingsGroup, SettingsRow, SettingsRowAlert } from "@/ui/settings-page.tsx";
import { SpacedText } from "@/ui/spaced-text.tsx";

/** The computers the member linked with the desktop app, each of which they can remove. */
export function LinkedComputerSettings() {
	const { data: linkedComputers, error } = useLinkedComputers();
	const forget = useForgetLinkedComputer();
	const [removing, setRemoving] = useState<LinkedComputer | null>(null);
	if (!linkedComputers && !error) return null;

	return (
		<SettingsGroup label="Your computers">
			{error && <SettingsRowAlert>{failureMessage(error)}</SettingsRowAlert>}
			{linkedComputers?.length === 0 && (
				<p className="m-0 px-4 py-4 text-xs text-muted-foreground">
					Install the Sugabots desktop app and sign in to link a computer.
				</p>
			)}
			{linkedComputers?.map((linkedComputer) => (
				<SettingsRow
					key={linkedComputer.id}
					label={linkedComputer.name}
					sub={
						<SpacedText
							parts={[
								linkStatus(linkedComputer, new Date()),
								platformName(linkedComputer.platform),
							]}
						/>
					}
					trailing={
						<IconButton
							label={`Remove ${linkedComputer.name}`}
							onClick={() => {
								forget.reset();
								setRemoving(linkedComputer);
							}}
						>
							<X size={16} />
						</IconButton>
					}
				/>
			))}
			<DeleteDialog
				open={removing !== null}
				onOpenChange={(open) => {
					if (!open) setRemoving(null);
				}}
				title={`Remove ${removing?.name ?? "this computer"}?`}
				description="The desktop app on it stops linking until it's linked again from that app."
				confirmLabel="Remove"
				pending={forget.isPending}
				error={forget.error ? failureMessage(forget.error) : undefined}
				onDelete={() => {
					if (!removing) return;
					return forget.mutateAsync(removing.id).then(
						() => setRemoving(null),
						() => {},
					);
				}}
			/>
		</SettingsGroup>
	);
}

function linkStatus(linkedComputer: LinkedComputer, now: Date): string {
	if (linkedComputer.online) return "Online";
	if (!linkedComputer.lastSeenAt) return "Never linked";
	return `Last seen ${formatTimeAfterVerb(new Date(linkedComputer.lastSeenAt), now)}`;
}

/** The operating system's name, from Node's `process.platform`, as the desktop app reports it. */
function platformName(platform: string): string {
	return PLATFORM_NAMES[platform] ?? platform;
}

const PLATFORM_NAMES: Record<string, string> = {
	darwin: "macOS",
	win32: "Windows",
	linux: "Linux",
};
