import type { Workspace } from "@sugabots/contracts";
import { createRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useWorkspaceEvents } from "@/lib/chat-events.ts";
import { type Session, useSession } from "@/lib/session.ts";
import {
	chooseWorkspace,
	useDeleteWorkspace,
	useWorkspace,
	useWorkspacePermissions,
	useWorkspaces,
} from "@/lib/workspace.ts";
import { LoadFailure } from "@/shell/LoadFailure.tsx";
import { Splash } from "@/shell/Splash.tsx";
import { lazyNamed } from "./lazy-screen.tsx";
import { requireSignedIn, rootRoute } from "./root.tsx";

const WorkspaceSetup = lazyNamed(() => import("@/screens/WorkspaceSetup.tsx"), "WorkspaceSetup");

interface WorkspaceSetupSearch {
	/**
	 * The workspace being set up, by its address. Written before the workspace
	 * is saved, so a reload while it saves picks up where it got to.
	 */
	workspace?: string;
}

/**
 * Setting up a workspace, the first or another, all at this one path: every
 * top-level path hides the workspace whose address matches it.
 */
export const workspaceSetupRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: "/workspace-setup",
	validateSearch: (search: Record<string, unknown>): WorkspaceSetupSearch => ({
		workspace: typeof search.workspace === "string" ? search.workspace : undefined,
	}),
	beforeLoad: requireSignedIn,
	pendingComponent: Splash,
	component: WorkspaceSetupRoute,
});

function WorkspaceSetupRoute() {
	const session = useSession();
	const { workspace: madeSlug } = workspaceSetupRoute.useSearch();
	const { isPending, failure, refetch } = useWorkspace();
	const workspaces = useWorkspaces();

	if (failure) {
		return <LoadFailure title="Couldn't start setup" error={failure.error} retry={refetch} />;
	}
	if (isPending) return <Splash />;
	return (
		<ChosenWorkspaceSetup
			session={session}
			made={workspaces.data?.find((one) => one.slug === madeSlug)}
		/>
	);
}

/**
 * Cancel chooses the workspace setup was opened from, or another when that is
 * the one being set up, and goes back to the page it was opened on. An
 * Operator without another workspace can return to Server Admin.
 *
 * Cancel deletes the workspace being set up while its setup is unfinished, if
 * the caller may delete it, as its owner may. One whose setup is finished stays.
 */
function ChosenWorkspaceSetup({
	session,
	made,
}: {
	session: Session;
	made: Workspace | undefined;
}) {
	useWorkspaceEvents();
	const router = useRouter();
	const openedFrom = useWorkspace().workspace;
	const workspaces = useWorkspaces().data;
	// Settled when setup opens, because making the workspace chooses it.
	const [returnTo] = useState(() =>
		openedFrom && openedFrom.id !== made?.id
			? openedFrom
			: workspaces?.find((one) => one.id !== made?.id),
	);
	const deleteWorkspace = useDeleteWorkspace();
	// Setup shows its steps only once the workspace being set up is chosen, so this is its standing.
	const may = useWorkspacePermissions();

	async function cancel() {
		if (made?.setUpAt === null && may.deleteWorkspace) {
			// One that cannot be deleted now stays; leaving still goes ahead.
			await deleteWorkspace.mutateAsync(made.id).catch(() => undefined);
		}
		if (returnTo) chooseWorkspace(returnTo.id);
		if (router.history.canGoBack()) router.history.back();
		else void router.navigate({ to: "/" });
	}

	return (
		<WorkspaceSetup
			session={session}
			workspace={made}
			onAddress={(slug) =>
				void router.navigate({ to: "/workspace-setup", search: { workspace: slug }, replace: true })
			}
			onCancel={returnTo || session.me?.serverRole === "operator" ? () => void cancel() : undefined}
		/>
	);
}
