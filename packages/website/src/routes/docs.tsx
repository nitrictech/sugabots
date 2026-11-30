import { createFileRoute, Outlet } from "@tanstack/react-router";
import { SiteHeader } from "@/components/site-header";
import { DocsMenu } from "@/docs/components/docs-nav";
import { DocsSearch } from "@/docs/components/docs-search";

export const Route = createFileRoute("/docs")({ component: DocsLayout });

function DocsLayout() {
	return (
		<>
			<SiteHeader
				placement="docs_header"
				section="docs"
				menu={<DocsMenu />}
				search={<DocsSearch />}
			/>
			<Outlet />
		</>
	);
}
