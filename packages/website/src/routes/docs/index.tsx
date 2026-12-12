import { createFileRoute, redirect } from "@tanstack/react-router";
import { firstDocPage } from "@/docs/nav";

/** `/docs` has no page of its own: it opens the docs on their first page. On the live site, the Worker sends it there first. */
export const Route = createFileRoute("/docs/")({
	beforeLoad: () => {
		throw redirect({ to: "/docs/$slug", params: { slug: firstDocPage.slug } });
	},
});
