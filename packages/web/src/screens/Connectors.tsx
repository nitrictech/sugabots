import { Wrench } from "lucide-react";
import { useConnectors, useProjectBotConnectors } from "@/lib/connectors.ts";
import { failureMessage } from "@/lib/failure.ts";
import { loadFailure } from "@/lib/query.ts";
import {
	ownerLink,
	ownerName,
	type ResourceOwner,
	resourcePermissions,
	resourceProjectId,
} from "@/lib/resource-owner.tsx";
import { DirectoryPage, Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { PageAddButton } from "@/ui/primitives/page-actions.tsx";
import { ConnectorPage } from "./ConnectorPage.tsx";
import { ConnectorsSettings, ProjectBotsConnectors } from "./ConnectorsSettings.tsx";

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
	const ownEmpty = own.isSuccess && own.data.length === 0;
	// With nothing at all to list, the empty state fills the page, as Automations' does,
	// unless a sign-in that didn't finish has to be said.
	const empty =
		!signInError &&
		ownEmpty &&
		("bot" in owner || (botsOwn.isSuccess && botsOwn.data.length === 0));
	// The project's empty row waits for its bots' own to load first, which may leave nothing at
	// all to list; once they have failed, asking again doesn't hide it. Only the row waits: the
	// bots' list stays mounted, as unmounting it would load it again.
	const ownWaits =
		ownEmpty && "project" in owner && botsOwn.data === undefined && !loadFailure(botsOwn);
	return (
		<DirectoryPage
			title="Connectors"
			empty={
				empty && {
					title: `No connectors for ${ownerName(owner)} yet`,
					icon: <Wrench strokeWidth={1.75} />,
					description: (
						<>
							A connector lets bots use another service, such as GitHub, Linear or Notion, with the
							access you sign in with.
							{!canManage && <> Ask someone who manages {ownerName(owner)} to add one.</>}
						</>
					),
				}
			}
			place={{ kind: "owner", owner }}
			actions={
				canManage && (
					<PageAddButton empty={empty} render={ownerLink(owner, { page: "newConnector" })}>
						Add connector
					</PageAddButton>
				)
			}
		>
			{!empty && (
				<>
					{signInError && (
						<Alert variant="destructive">Signing in didn't finish: {signInError}</Alert>
					)}
					{!ownWaits && <ConnectorsSettings owner={owner} />}
					{"project" in owner && <ProjectBotsConnectors project={owner.project} />}
				</>
			)}
		</DirectoryPage>
	);
}

/** One of the owner's connectors on its own page, under its Connectors. */
function OneConnector({ owner, connectorId }: { owner: ResourceOwner; connectorId: string }) {
	const connectors = useConnectors(resourceProjectId(owner));
	const connector = connectors.data?.find((one) => one.id === connectorId);
	if (connector) return <ConnectorPage connector={connector} owner={owner} />;
	return (
		<Page title="Connector" place={{ kind: "owner", owner, under: "connectors" }}>
			{!connectors.isPending && (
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
