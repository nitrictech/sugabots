import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SiteHeader } from "@/components/site-header";
import { siteLinks } from "@/site-links";
import { blogMeta } from "@/site-meta";

export const Route = createFileRoute("/blog")({
	// Feed readers find the blog's feed from any of its pages.
	head: () => ({
		links: [
			{
				rel: "alternate",
				type: "application/rss+xml",
				title: blogMeta.title,
				href: siteLinks.blogFeed,
			},
		],
	}),
	component: BlogLayout,
});

function BlogLayout() {
	return (
		<>
			<SiteHeader placement="blog_header" section="blog" />
			<Outlet />
		</>
	);
}
