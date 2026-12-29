import { useQuery } from "@tanstack/react-query";
import { createRoute, Navigate } from "@tanstack/react-router";
import { useNotificationsInThisBrowser } from "@/lib/notifications.ts";
import { useSession, useSignOut } from "@/lib/session.ts";
import { workspacesQuery } from "@/lib/workspace.ts";
import { lazyNamed } from "./lazy-screen.tsx";
import { requireSignedIn, rootRoute } from "./root.tsx";

const ServerAdmin = lazyNamed(() => import("@/screens/ServerAdmin.tsx"), "ServerAdmin");

export const serverAdminRoute = createRoute({
	getParentRoute: () => rootRoute,
	// Two segments leave the workspace named "server" reachable.
	path: "/server/admin",
	beforeLoad: requireSignedIn,
	component: function ServerAdminRoute() {
		const { me, refresh } = useSession();
		const signOut = useSignOut();
		// Joining or leaving updates this list before /me. No workspace request is needed here.
		const { data: workspaces } = useQuery({ ...workspacesQuery, enabled: false });
		// The user's stream also ends when the installation owner revokes their role.
		useNotificationsInThisBrowser();
		if (me?.serverRole !== "operator") return <Navigate to="/" replace />;
		return (
			<ServerAdmin
				operatorId={me.user.id}
				hasWorkspaces={(workspaces ?? me.workspaces).length > 0}
				onSignOut={signOut}
				onAccessLost={refresh}
			/>
		);
	},
});
