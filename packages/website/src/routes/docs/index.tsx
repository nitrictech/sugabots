import { createFileRoute, Link } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowRightIcon } from "lucide-react";
import { motion } from "motion/react";
import { Reveal, RevealItem, riseIn } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { type DocAccent, type DocGroup, type DocIcon, docGroups } from "@/docs/nav";
import { docPages, findDocPage } from "@/docs/pages";
import { callToAction } from "@/landing/call-to-action";
import { PeekingBots } from "@/landing/peeking-bots";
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

/** Each group's mark in one of the logo's colours: its bar, and its pages' icons on a tint of it. */
const ACCENTS = {
	green: { bar: "bg-landing-logo-green", icon: "bg-landing-logo-green/12 text-landing-logo-green" },
	blue: { bar: "bg-landing-logo-blue", icon: "bg-landing-logo-blue/12 text-landing-logo-blue" },
	red: { bar: "bg-landing-logo-red", icon: "bg-landing-logo-red/12 text-landing-logo-red" },
	orange: {
		bar: "bg-landing-logo-orange",
		icon: "bg-landing-logo-orange/12 text-landing-logo-orange",
	},
} as const satisfies Record<DocAccent, { bar: string; icon: string }>;

/** A link to a page: the landing page's card, lightening under the pointer. */
const PAGE_LINK =
	"group flex h-full border border-landing-frame bg-landing-card transition-colors hover:border-landing-control hover:bg-landing-raised";

/** The arrow a page's link ends in, which moves as the link is pointed at. */
function LinkArrow() {
	return (
		<ArrowRightIcon
			aria-hidden
			className="size-4 shrink-0 text-landing-faint transition group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none"
		/>
	);
}

/** A page's icon on a tint of its group's colour. */
function PageIcon({
	icon: Icon,
	accent,
	large = false,
}: {
	icon: DocIcon;
	accent: DocAccent;
	large?: boolean;
}) {
	return (
		<span
			className={cn(
				"flex shrink-0 items-center justify-center rounded-xl",
				large ? "size-11" : "size-9",
				ACCENTS[accent].icon,
			)}
		>
			<Icon className={large ? "size-5" : "size-4.5"} strokeWidth={1.75} />
		</span>
	);
}

/**
 * A group of pages: a bar in its colour over its title and what it covers,
 * then its pages. The first group, where a reader starts, is a numbered card
 * for each page, read in order; the rest are rows. Every link ends in an
 * arrow, so it reads as a link to follow.
 */
function GroupSection({ group, first }: { group: DocGroup; first: boolean }) {
	return (
		<section className="flex flex-col gap-8 pt-24 sm:pt-32">
			<div className="flex max-w-160 flex-col gap-3">
				<span aria-hidden className={cn("mb-2 h-1 w-10 rounded-full", ACCENTS[group.accent].bar)} />
				<h2 className="text-3xl lg:text-4xl/none font-bold tracking-tight text-balance">
					{group.title}
				</h2>
				<p className="text-base/normal text-pretty text-muted-foreground">{group.summary}</p>
			</div>
			<Reveal className={cn("grid gap-3", first ? "md:grid-cols-3 md:gap-5" : "md:grid-cols-2")}>
				{group.pages.map(({ slug, icon }, place) => {
					const page = findDocPage(slug);
					if (!page) return null;
					return (
						<RevealItem key={slug}>
							{first ? (
								<Link
									to="/docs/$slug"
									params={{ slug }}
									className={cn(PAGE_LINK, "flex-col gap-5 rounded-3xl p-6")}
								>
									<span className="flex items-start justify-between">
										<PageIcon icon={icon} accent={group.accent} large />
										<span className="text-sm font-medium text-landing-faint tabular-nums">
											{place + 1}
										</span>
									</span>
									<span className="flex flex-col gap-2">
										<span className="text-xl/tight font-semibold">{page.title}</span>
										<span className="text-sm/normal text-pretty text-muted-foreground">
											{page.description}
										</span>
									</span>
									<span className="mt-auto flex items-center gap-1.5 text-sm font-medium">
										Read
										<LinkArrow />
									</span>
								</Link>
							) : (
								<Link
									to="/docs/$slug"
									params={{ slug }}
									className={cn(PAGE_LINK, "items-center gap-4 rounded-2xl px-5 py-4")}
								>
									<PageIcon icon={icon} accent={group.accent} />
									<span className="flex min-w-0 flex-1 flex-col gap-1">
										<span className="font-semibold">{page.title}</span>
										<span className="text-sm/normal text-pretty text-muted-foreground">
											{page.description}
										</span>
									</span>
									<LinkArrow />
								</Link>
							)}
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
			<main className={siteColumn}>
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
				{docGroups.map((group, place) => (
					<GroupSection key={group.title} group={group} first={place === 0} />
				))}
			</main>
			<PeekingBots />
			<SiteFooter />
		</>
	);
}
