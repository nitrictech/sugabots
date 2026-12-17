import type { Bot } from "@sugabots/contracts";
import type { ReactNode } from "react";
import { useAutomationActions, useRestrictableAutomations } from "@/lib/automations.ts";
import { useConnectorActions, useRestrictableConnectors } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { resourceProjectId } from "@/lib/resource-owner.tsx";
import { BotCrumb } from "@/shell/BotCrumb.tsx";
import { Page } from "@/shell/Page.tsx";
import { SettingsGroup, SettingsPage, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";

export function BotConnectorRestrictions({ bot }: { bot: Bot }) {
	const connectors = useRestrictableConnectors(resourceProjectId({ bot }));
	const { update } = useConnectorActions(resourceProjectId({ bot }));
	return (
		<Restrictions bot={bot} title="Connectors" error={update.error ?? connectors.error}>
			{connectors.data?.map(({ id, name, enabled }) => (
				<SettingsRow
					key={id}
					label={name}
					trailing={
						<Switch
							aria-label={`Turn off ${name}`}
							checked={enabled}
							disabled={!enabled || update.isPending}
							onCheckedChange={() => update.mutate({ connectorId: id, json: { enabled: false } })}
						/>
					}
				/>
			))}
		</Restrictions>
	);
}

export function BotAutomationRestrictions({ bot }: { bot: Bot }) {
	const projectId = resourceProjectId({ bot });
	const automations = useRestrictableAutomations(projectId);
	const { update } = useAutomationActions();
	return (
		<Restrictions bot={bot} title="Automations" error={update.error ?? automations.error}>
			{automations.data?.map(({ id, name, state }) => (
				<SettingsRow
					key={id}
					label={name}
					trailing={
						<Switch
							aria-label={`Pause ${name}`}
							checked={state === "enabled"}
							disabled={state === "paused" || update.isPending}
							onCheckedChange={() =>
								update.mutate({ projectId, automationId: id, json: { state: "paused" } })
							}
						/>
					}
				/>
			))}
		</Restrictions>
	);
}

function Restrictions({
	bot,
	title,
	error,
	children,
}: {
	bot: Bot;
	title: string;
	error: unknown;
	children: ReactNode;
}) {
	return (
		<Page title={title} parent={<BotCrumb bot={bot} />} place={{ kind: "owner", owner: { bot } }}>
			<SettingsPage>
				{error != null && <Alert variant="destructive">{failureMessage(error)}</Alert>}
				<SettingsGroup label="Turn off" headingLevel={2}>
					{children}
				</SettingsGroup>
			</SettingsPage>
		</Page>
	);
}
