import { useAutomationActions, useRestrictableAutomations } from "@/lib/automations.ts";
import { useBotsForRestriction } from "@/lib/bots.ts";
import { useConnectorActions, useRestrictableConnectors } from "@/lib/connectors.ts";
import { failureMessage, isAccessDenied } from "@/lib/failure.ts";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { DeleteBot } from "./BotSettingsPage.tsx";

/** Only the restriction controls for another member's Personal bot belong here. */
export function BotRestrictions({ workspaceId, botId }: { workspaceId: string; botId: string }) {
	const { data, error } = useBotsForRestriction(workspaceId);
	if (error && (!data || isAccessDenied(error)))
		return <Alert variant="destructive">{failureMessage(error)}</Alert>;
	const bot = data?.find((one) => one.id === botId);
	if (!bot) return null;
	return (
		<>
			<Alert>
				You can turn off connectors, pause automations or delete this Personal bot. Its chats and
				files stay private.
			</Alert>
			{bot.defaultProjectId && <Restrictions projectId={bot.defaultProjectId} />}
			{bot.permissions.delete && <DeleteBot bot={bot} fromWorkspaceSettings />}
		</>
	);
}

function Restrictions({ projectId }: { projectId: string }) {
	const connectors = useRestrictableConnectors(projectId);
	const { update: disable } = useConnectorActions(projectId);
	const automations = useRestrictableAutomations(projectId);
	const { update: pause } = useAutomationActions();
	const error = disable.error ?? pause.error ?? connectors.error ?? automations.error;
	return (
		<>
			{error != null && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			{connectors.data?.length ? (
				<SettingsGroup label="Connectors">
					{connectors.data.map(({ id, name, enabled }) => (
						<SettingsRow
							key={id}
							label={name}
							trailing={
								<Switch
									aria-label={`Turn off ${name}`}
									checked={enabled}
									disabled={!enabled || disable.isPending}
									onCheckedChange={() =>
										disable.mutate({ connectorId: id, json: { enabled: false } })
									}
								/>
							}
						/>
					))}
				</SettingsGroup>
			) : null}
			{automations.data?.length ? (
				<SettingsGroup label="Automations">
					{automations.data.map(({ id, name, state }) => (
						<SettingsRow
							key={id}
							label={name}
							trailing={
								<Switch
									aria-label={`Pause ${name}`}
									checked={state === "enabled"}
									disabled={state === "paused" || pause.isPending}
									onCheckedChange={() =>
										pause.mutate({ projectId, automationId: id, json: { state: "paused" } })
									}
								/>
							}
						/>
					))}
				</SettingsGroup>
			) : null}
		</>
	);
}
