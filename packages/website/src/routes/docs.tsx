import { createFileRoute, Outlet } from "@tanstack/react-router";
import { cn } from "cn";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { DocsMenu, DocsSidebar } from "@/docs/components/docs-nav";
import { DocsSearch } from "@/docs/components/docs-search";
import { siteColumn } from "@/layout";

export const Route = createFileRoute("/docs")({ component: DocsLayout });

/**
 * Every docs page: the header, the page list beside the page, and the footer.
 * The page list is here, not in each page, so it keeps its scroll as the
 * reader moves between pages.
 */
function DocsLayout() {
	return (
		<>
			<SiteHeader placement="docs_header" inDocs menu={<DocsMenu />} search={<DocsSearch />} />
			<div className={cn(siteColumn, "flex gap-10")}>
				<DocsSidebar />
				<Outlet />
			</div>
			<SiteFooter />
		</>
	);
}
