import type { QueryClient } from "@tanstack/react-query";
import {
	createRootRouteWithContext,
	Link,
	type ParsedLocation,
	redirect,
} from "@tanstack/react-router";
import type { Session } from "@/lib/session.ts";
import { EmptyPage } from "@/shell/Page.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";

/**
 * What the route guards and loaders read. A route takes its context when it loads, so a
 * component reading it would not see you change, as when you rename yourself,
 * until the next navigation: components read the session with `useSession()`.
 */
export interface RouterContext {
	user: Session["user"];
	/** The session's query cache, which loaders prime for the page they lead to. */
	queries: QueryClient;
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
	notFoundComponent: () => (
		<MissingPage title="Page not found">This link may be out of date.</MissingPage>
	),
});

/** An unrecognized address has no workspace navigation. The index opens a workspace the member can use. */
export function MissingPage({ title, children }: { title: string; children: string }) {
	return (
		<Surface as="main" variant="muted" className="flex min-h-full flex-col">
			<EmptyPage
				page="directory"
				title={title}
				actions={
					<Link to="/" className={buttonVariants({ size: "lg", className: "max-md:min-h-11" })}>
						Go to Home
					</Link>
				}
			>
				{children}
			</EmptyPage>
		</Surface>
	);
}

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
	if (context.user === null) {
		throw redirect({
			to: "/sign-in",
			search: location.href === "/" ? {} : { returnTo: location.href },
		});
	}
}
