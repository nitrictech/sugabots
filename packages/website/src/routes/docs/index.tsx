import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowRightIcon } from "lucide-react";
import { motion } from "motion/react";
import { Reveal, RevealItem, riseIn } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { type DocGroup, docGroups } from "@/docs/nav";
import { docPages, findDocPage } from "@/docs/pages";
import { callToAction } from "@/landing/call-to-action";
import { pageHeading, pageIntro, pageTop, siteColumn } from "@/layout";
import { docsMeta } from "@/site-meta";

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

/**
 * A group of pages: its title and what it covers, over a row for each page.
 * Each row ends in an arrow and lightens under the pointer, so it reads as a
 * link to follow, not a card to look at.
 */
function GroupSection({ group }: { group: DocGroup }) {
	return (
		<section className="flex flex-col gap-8 pt-24 sm:pt-32">
			<div className="flex max-w-160 flex-col gap-3">
				<h2 className="text-3xl lg:text-4xl/none font-bold tracking-tight text-balance">
					{group.title}
				</h2>
				<p className="text-base/normal text-pretty text-muted-foreground">{group.summary}</p>
			</div>
			<Reveal className="grid gap-3 md:grid-cols-2">
				{group.pages.map(({ slug }) => {
					const page = findDocPage(slug);
					if (!page) return null;
					return (
						<RevealItem key={slug}>
							<Link
								to="/docs/$slug"
								params={{ slug }}
								className="group flex h-full items-center gap-4 rounded-2xl border border-landing-frame bg-landing-card px-5 py-4 transition-colors hover:border-landing-control hover:bg-landing-raised"
							>
								<span className="flex min-w-0 flex-1 flex-col gap-1">
									<span className="font-semibold">{page.title}</span>
									<span className="text-sm/normal text-pretty text-muted-foreground">
										{page.description}
									</span>
								</span>
								<ArrowRightIcon
									aria-hidden
									className="size-4 shrink-0 text-landing-faint transition group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none"
								/>
							</Link>
						</RevealItem>
					);
				})}
			</Reveal>
		</section>
	);
}

function DocsHome() {
	const [firstPage] = docPages;
	return (
		<>
			<main className={cn(siteColumn, "pb-24")}>
				<section className={pageTop}>
					<Reveal delay={0.1} className="flex flex-col items-start gap-7">
						<motion.h1 variants={riseIn} className={pageHeading}>
							Learn Sugabots.
						</motion.h1>
						<motion.p variants={riseIn} className={pageIntro}>
							Everything you need to set up a workspace, fill it with members and bots, and keep it
							running.
						</motion.p>
						{firstPage && (
							<RevealItem className="mt-1 flex flex-wrap gap-3">
								<Link to="/docs/$slug" params={{ slug: firstPage.slug }} className={callToAction()}>
									Start with the basics
								</Link>
								<Link
									to="/docs/$slug"
									params={{ slug: "quickstart" }}
									className={callToAction({ variant: "secondary" })}
								>
									Run it yourself
								</Link>
							</RevealItem>
						)}
					</Reveal>
				</section>
				{docGroups.map((group) => (
					<GroupSection key={group.title} group={group} />
				))}
			</main>
			<SiteFooter />
		</>
	);
}
