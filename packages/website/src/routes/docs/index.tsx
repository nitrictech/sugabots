import { createFileRoute } from "@tanstack/react-router";
import { cn } from "cn";
import { SiteFooter } from "@/components/site-footer";
import { DocsSidebar } from "@/docs/components/docs-nav";
import { docsComponents } from "@/docs/components/mdx-components";
import GettingStarted from "@/docs/home.mdx";
import { docsColumnPadding, siteColumn } from "@/layout";
import { docsMeta, gettingStartedMeta } from "@/site-meta";

export const Route = createFileRoute("/docs/")({
	head: () => ({
		meta: [
			{ title: docsMeta.title },
			{ name: "description", content: docsMeta.description },
			{ property: "og:title", content: docsMeta.title },
			{ property: "og:description", content: docsMeta.description },
		],
	}),
	component: DocsHome,
});

/** The docs' home: how to start, beside the list of every page. */
function DocsHome() {
	return (
		<>
			<div className={cn(siteColumn, "flex gap-10")}>
				<DocsSidebar />
				<main className={cn("docs-content min-w-0 flex-1", docsColumnPadding)}>
					<article className="mx-auto max-w-3xl">
						<header className="flex flex-col gap-3 pb-6">
							<h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-balance">
								{gettingStartedMeta.title}
							</h1>
							<p className="text-lg/normal text-pretty text-muted-foreground">
								{gettingStartedMeta.description}
							</p>
						</header>
						<GettingStarted components={docsComponents} />
					</article>
				</main>
			</div>
			<SiteFooter />
		</>
	);
}
