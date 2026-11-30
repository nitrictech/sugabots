import { createFileRoute, notFound } from "@tanstack/react-router";
import { cn } from "cn";
import { motion } from "motion/react";
import { Reveal, RevealItem, riseIn } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { CopyPageButton } from "@/docs/components/copy-page-button";
import { DocsSidebar } from "@/docs/components/docs-nav";
import { docsComponents } from "@/docs/components/mdx-components";
import { OnThisPage } from "@/docs/components/on-this-page";
import { PageLinks } from "@/docs/components/page-links";
import { findDocPage, neighbours } from "@/docs/pages";
import { siteColumn } from "@/layout";

export const Route = createFileRoute("/docs/$slug")({
	loader: ({ params }) => {
		const page = findDocPage(params.slug);
		if (!page) throw notFound();
		return { title: page.title, description: page.description };
	},
	head: ({ loaderData }) => ({
		meta: loaderData && [
			{ title: `${loaderData.title} | Sugabots docs` },
			{ name: "description", content: loaderData.description },
			{ property: "og:title", content: `${loaderData.title} | Sugabots docs` },
			{ property: "og:description", content: loaderData.description },
		],
	}),
	component: DocsPage,
});

function DocsPage() {
	const { slug } = Route.useParams();
	// The loader has already turned an unknown slug away.
	const page = findDocPage(slug);
	if (!page) return null;
	const { Content } = page;

	return (
		<>
			<div className={cn(siteColumn, "flex gap-10")}>
				<DocsSidebar />
				<main className="docs-content min-w-0 flex-1 py-10 lg:py-14">
					<article className="mx-auto max-w-3xl">
						{/* Keyed so each page's header plays in as it arrives. */}
						<Reveal key={slug} className="flex flex-col gap-5 pb-4">
							<motion.h1
								variants={riseIn}
								className="text-4xl lg:text-5xl/none font-bold tracking-tight text-balance"
							>
								{page.title}
							</motion.h1>
							<motion.p
								variants={riseIn}
								className="text-lg/normal text-muted-foreground text-pretty"
							>
								{page.description}
							</motion.p>
							<RevealItem className="xl:hidden">
								<CopyPageButton markdown={page.markdown} />
							</RevealItem>
						</Reveal>
						<Content components={docsComponents} />
						<PageLinks {...neighbours(page)} />
					</article>
				</main>
				<aside className="sticky top-(--site-header-height) hidden max-h-below-header w-52 shrink-0 flex-col gap-6 overflow-y-auto py-10 xl:flex">
					<CopyPageButton markdown={page.markdown} />
					<OnThisPage headings={page.headings} />
				</aside>
			</div>
			<SiteFooter />
		</>
	);
}
