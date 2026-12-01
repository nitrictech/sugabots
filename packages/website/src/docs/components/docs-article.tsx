import { cn } from "cn";
import { SiteFooter } from "@/components/site-footer";
import { CopyPageButton } from "@/docs/components/copy-page-button";
import { DocsSidebar } from "@/docs/components/docs-nav";
import { docsComponents } from "@/docs/components/mdx-components";
import { OnThisPage } from "@/docs/components/on-this-page";
import { PageLinks } from "@/docs/components/page-links";
import { type DocPage, neighbours } from "@/docs/pages";
import { docsColumnPadding, siteColumn } from "@/layout";

/**
 * A docs page between the docs' page list and its own sections: its title,
 * its lede, then its words and the pages either side of it. The
 * copy button sits above its sections, or beside its title where they're hidden.
 */
export function DocsArticle({ page }: { page: DocPage }) {
	const { Content } = page;
	return (
		<>
			<div className={cn(siteColumn, "flex gap-10")}>
				<DocsSidebar />
				<main className={cn("docs-content min-w-0 flex-1", docsColumnPadding)}>
					<article className="mx-auto max-w-3xl">
						<header className="flex flex-col gap-3 pb-6">
							<div className="flex items-start justify-between gap-6">
								<h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-balance">
									{page.title}
								</h1>
								{/* Only where the list of the page's sections is hidden; wide screens show it above that list. */}
								<CopyPageButton page={page} className="mt-1 shrink-0 xl:hidden" />
							</div>
							<p className="text-lg/normal text-pretty text-muted-foreground">{page.description}</p>
						</header>
						<Content components={docsComponents} />
						<PageLinks {...neighbours(page)} />
					</article>
				</main>
				<aside
					className={cn(
						"sticky top-(--site-header-height) hidden max-h-below-header w-52 shrink-0 overflow-y-auto xl:block",
						docsColumnPadding,
					)}
				>
					{/* Its middle level with the title's first line, as it is beside the title on narrower screens. */}
					<CopyPageButton page={page} fill className="mt-1 mb-8" />
					<OnThisPage headings={page.headings} />
				</aside>
			</div>
			<SiteFooter />
		</>
	);
}
