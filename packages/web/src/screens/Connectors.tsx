import { Plus } from "lucide-react";
import { useConnectors, useProjectBotConnectors } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import {
	ownerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { OwnerCrumb, OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import { Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { SettingsPage } from "@/ui/patterns/settings-page.tsx";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { ConnectorPage } from "./ConnectorPage.tsx";
import { ConnectorsSettings, NoConnectors, ProjectBotsConnectors } from "./ConnectorsSettings.tsx";

/**
 * A bot's or a project's connectors, as one of its own pages beside its
 * chats: the services it is connected to, each with what its tools are set
 * to, and a link to add another; or, with `connectorId`, that one on its own page.
 * A bot's are its default project's. A project's page shows its bots' own
 * too, which they use there as well.
 */
export function ConnectorsPage({
	owner,
	connectorId,
	signInError,
}: {
	owner: ResourceOwner;
	connectorId?: string;
	/** Why the OAuth sign-in that just returned here did not finish, in our own words. */
	signInError?: string;
}) {
	return connectorId === undefined ? (
		<ConnectorList owner={owner} signInError={signInError} />
	) : (
		<OneConnector key={connectorId} owner={owner} connectorId={connectorId} />
	);
}

function ConnectorList({ owner, signInError }: { owner: ResourceOwner; signInError?: string }) {
	const canManage = resourcePermissions(owner).manageConnectors;
	const projectId = resourceProjectId(owner);
	const own = useConnectors(projectId);
	const botsOwn = useProjectBotConnectors(projectId, "project" in owner);
	// With nothing at all to list, the empty state fills the page, as Automations' does.
	const none =
		!signInError && own.data?.length === 0 && ("bot" in owner || botsOwn.data?.length === 0);
	return (
		<Page
			title="Connectors"
			parent={<OwnerCrumb owner={owner} />}
			place={{ kind: "owner", owner }}
			actions={
				canManage && (
					<IconButton
						label="Add connector"
						shape="square"
						render={ownerLink(owner, { page: "newConnector" })}
					>
						<Plus size={16} strokeWidth={1.75} />
					</IconButton>
				)
			}
		>
			{none ? (
				<NoConnectors owner={owner} page="fill" />
			) : (
				<SettingsPage>
					<ConnectorsSettings owner={owner} signInError={signInError} />
					{"project" in owner && <ProjectBotsConnectors project={owner.project} />}
				</SettingsPage>
			)}
		</Page>
	);
}

/** One of the owner's connectors on its own page, under its Connectors. */
function OneConnector({ owner, connectorId }: { owner: ResourceOwner; connectorId: string }) {
	const connectors = useConnectors(resourceProjectId(owner));
	const connector = connectors.data?.find((one) => one.id === connectorId);
	return (
		<Page
			title={connector?.name ?? "Connector"}
			parent={<OwnerPageCrumb owner={owner} page="connectors" />}
			place={{ kind: "owner", owner }}
		>
			{connectors.isPending ? null : connector ? (
				<ConnectorPage connector={connector} owner={owner} />
			) : (
				<EmptyState
					page="min"
					title={connectors.isError ? "Couldn't load this connector" : "Connector not found"}
				>
					{connectors.isError
						? failureMessage(connectors.error)
						: `It may have been removed from ${ownerName(owner)}.`}
				</EmptyState>
			)}
		</Page>
	);
}
