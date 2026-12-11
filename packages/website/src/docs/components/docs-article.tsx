import { cn } from "cn";
import type { ReactNode } from "react";
import { SiteFooter } from "@/components/site-footer";
import { CopyPageButton } from "@/docs/components/copy-page-button";
import { DocsSidebar } from "@/docs/components/docs-nav";
import { docsComponents } from "@/docs/components/mdx-components";
import { OnThisPage } from "@/docs/components/on-this-page";
import { PageLinks } from "@/docs/components/page-links";
import { type DocPage, neighbours } from "@/docs/pages";
import { docsColumnPadding, siteColumn } from "@/layout";

interface DocsPageLayoutProps {
	title: string;
	/** The lede under the title. */
	description: string;
	/** Beside the title, such as the page's copy button. */
	titleAction?: ReactNode;
	/** A column to the right of the page, from extra-wide screens up. */
	aside?: ReactNode;
	children: ReactNode;
}

/** A page of the docs beside their page list: its title and lede, then its words. */
export function DocsPageLayout({
	title,
	description,
	titleAction,
	aside,
	children,
}: DocsPageLayoutProps) {
	return (
		<>
			<div className={cn(siteColumn, "flex gap-10")}>
				<DocsSidebar />
				<main className={cn("docs-content min-w-0 flex-1", docsColumnPadding)}>
					<article className="mx-auto max-w-3xl">
						<header className="flex flex-col gap-3 pb-6">
							<div className="flex items-start justify-between gap-6">
								<h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-balance">
									{title}
								</h1>
								{titleAction}
							</div>
							<p className="text-lg/normal text-pretty text-muted-foreground">{description}</p>
						</header>
						{children}
					</article>
				</main>
				{aside && (
					<aside
						className={cn(
							"sticky top-(--site-header-height) hidden max-h-below-header w-52 shrink-0 overflow-y-auto xl:block",
							docsColumnPadding,
						)}
					>
						{aside}
					</aside>
				)}
			</div>
			<SiteFooter />
		</>
	);
}

/**
 * A docs page between the docs' page list and its own sections: its title,
 * its lede, then its words and the pages either side of it. The
 * copy button sits above its sections, or beside its title where they're hidden.
 */
export function DocsArticle({ page }: { page: DocPage }) {
	const { Content } = page;
	return (
		<DocsPageLayout
			title={page.title}
			description={page.description}
			// Only where the list of the page's sections is hidden; wide screens show it above that list.
			// Keyed by page, so moving to another page starts them fresh: Copy page's feedback is for the page it copied.
			titleAction={
				<CopyPageButton key={page.slug} page={page} className="mt-1 shrink-0 xl:hidden" />
			}
			aside={
				<>
					{/* Its middle level with the title's first line, as it is beside the title on narrower screens. */}
					<CopyPageButton key={page.slug} page={page} fill className="mt-1 mb-8" />
					<OnThisPage headings={page.headings} />
				</>
			}
		>
			<Content components={docsComponents} />
			<PageLinks {...neighbours(page)} />
		</DocsPageLayout>
	);
}
