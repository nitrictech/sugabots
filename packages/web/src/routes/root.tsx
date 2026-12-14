import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, type ParsedLocation, redirect } from "@tanstack/react-router";
import type { Session } from "@/lib/session.ts";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";

/**
 * What the route guards and loaders read. A route takes its context when it loads, so a
 * component reading it would not see you change, as when you rename yourself,
 * until the next navigation: components read the session with `useSession()`.
 */
export interface RouterContext {
	member: Session["member"];
	/** The session's query cache, which loaders prime for the page they lead to. */
	queries: QueryClient;
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
	notFoundComponent: () => (
		<Surface variant="muted" className="grid h-full place-items-center">
			<EmptyState title="Page not found">
				The link may be old, or the workspace may have moved on.
			</EmptyState>
		</Surface>
	),
});

/**
 * Signed out means the sign-in page. `undefined` cannot reach here: `main.tsx`
 * waits for `/me` to answer before it mounts the router at all.
 */
export function requireSignedIn({
	context,
	location,
}: {
	context: RouterContext;
	location: ParsedLocation;
}): void {
	if (context.member === null) {
		throw redirect({
			to: "/sign-in",
			search: location.href === "/" ? {} : { returnTo: location.href },
		});
	}
}
