import type { Bot } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { useAutomationActions, useRestrictableAutomations } from "@/lib/automations.ts";
import { useBotsForRestriction } from "@/lib/bots.ts";
import { useConnectorActions, useRestrictableConnectors } from "@/lib/connectors.ts";
import { failureMessage, isAccessDenied } from "@/lib/failure.ts";
import { settingsLink } from "@/lib/links.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { SettingsGroup, SettingsPage, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { DeleteBot } from "./BotSettingsPage.tsx";

/** Only the restriction controls for other members' Personal bots belong in Workspace Settings. */
export function BotRestrictions({
	workspaceId,
	selected,
}: {
	workspaceId: string;
	selected?: string;
}) {
	const { data: bots, error } = useBotsForRestriction(workspaceId);
	if (error && (!bots || isAccessDenied(error)))
		return (
			<SettingsPage title="Personal bots">
				<Alert variant="destructive">{failureMessage(error)}</Alert>
			</SettingsPage>
		);
	if (!bots) return null;
	if (selected) {
		const bot = bots.find((one) => one.id === selected);
		if (!bot)
			return (
				<SettingsPage title="Personal bot not found">
					<Alert>This bot is no longer listed.</Alert>
				</SettingsPage>
			);
		return (
			<SettingsPage key={bot.id} title={bot.name} description={whoseBot(bot)}>
				{bot.defaultProjectId && <Restrictions projectId={bot.defaultProjectId} />}
				{bot.permissions.delete && <DeleteBot bot={bot} />}
			</SettingsPage>
		);
	}
	return (
		<SettingsPage
			title="Personal bots"
			description="You can turn off connectors, pause automations or delete another member's Personal bot. Their chats and files stay private."
		>
			<SettingsGroup>
				{bots.length === 0 && <SettingsRow label="No other members have Personal bots." />}
				{bots.map((bot) => (
					<SettingsRow
						key={bot.id}
						label={bot.name}
						sub={whoseBot(bot)}
						icon={<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={20} />}
						render={<Link {...settingsLink({ kind: "personalBot", bot: bot.id })} />}
						chevron
					/>
				))}
			</SettingsGroup>
		</SettingsPage>
	);
}

function whoseBot(bot: Bot) {
	const kind = bot.assistant ? "Personal Assistant" : "Personal bot";
	return bot.createdBy
		? `${bot.createdBy.name}'s ${kind} (${bot.createdBy.email})`
		: `${kind} (${bot.id})`;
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
