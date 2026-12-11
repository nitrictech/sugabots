import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
	createMemoryHistory,
	createRootRoute,
	createRouter,
	type RouterHistory,
	RouterProvider,
} from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { createQueryClient } from "@/lib/query.ts";
import { ToastProvider } from "@/ui/primitives/toast.tsx";

/**
 * Renders `children` inside a route, where `useWorkspace` reads the workspace
 * from, at `history`'s address, where a test can read where it goes.
 */
export function InRoute({
	children,
	queries: given,
	history,
}: {
	children: ReactNode;
	queries?: QueryClient;
	history?: RouterHistory;
}) {
	const [queries] = useState(() => given ?? createQueryClient());
	const [router] = useState(() =>
		createRouter({
			routeTree: createRootRoute({ component: () => children }),
			history: history ?? createMemoryHistory(),
		}),
	);
	return (
		<QueryClientProvider client={queries}>
			<ToastProvider>
				<RouterProvider router={router} />
			</ToastProvider>
		</QueryClientProvider>
	);
}
