import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SiteHeader } from "@/components/site-header";

export const Route = createFileRoute("/blog")({ component: BlogLayout });

function BlogLayout() {
	return (
		<>
			<SiteHeader placement="blog_header" section="blog" />
			<Outlet />
		</>
	);
}
