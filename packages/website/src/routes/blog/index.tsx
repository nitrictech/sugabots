import { createFileRoute } from "@tanstack/react-router";
import { cn } from "cn";
import { RssIcon } from "lucide-react";
import { motion } from "motion/react";
import { PostCard } from "@/blog/components/post-card";
import { blogPosts } from "@/blog/posts";
import { Reveal, RevealItem, riseIn } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { callToAction } from "@/landing/call-to-action";
import { PeekingBots } from "@/landing/peeking-bots";
import { pageHeading, pageIntro, pageTop, siteColumn } from "@/layout";
import { siteLinks } from "@/site-links";
import { blogMeta } from "@/site-meta";

export const Route = createFileRoute("/blog/")({
	head: () => ({
		meta: [
			{ title: blogMeta.title },
			{ name: "description", content: blogMeta.description },
			{ property: "og:title", content: blogMeta.title },
			{ property: "og:description", content: blogMeta.description },
		],
	}),
	component: BlogHome,
});

/**
 * The blog's heading, in the landing page's voice, and its feed; then its
 * posts, newest first, as cards in a grid under a rule.
 */
function BlogHome() {
	return (
		<>
			<main>
				<header className={cn(siteColumn, pageTop, "pb-10 sm:pb-14")}>
					<Reveal
						delay={0.1}
						className="flex flex-col items-start gap-7 md:flex-row md:items-end md:justify-between"
					>
						<div className="flex flex-col gap-5">
							<motion.h1 variants={riseIn} className={pageHeading}>
								Building Sugabots in the open.
							</motion.h1>
							<motion.p variants={riseIn} className={pageIntro}>
								{blogMeta.description}
							</motion.p>
						</div>
						<RevealItem className="shrink-0">
							<a
								href={siteLinks.blogFeed}
								className={cn(callToAction({ variant: "secondary", size: "small" }), "gap-1.5")}
							>
								<RssIcon aria-hidden className="size-3.5" />
								RSS feed
							</a>
						</RevealItem>
					</Reveal>
				</header>
				<section className="border-t border-landing-line">
					<Reveal
						className={cn(
							siteColumn,
							"grid gap-x-6 gap-y-12 pt-10 pb-16 sm:grid-cols-2 sm:pt-14 sm:pb-24 lg:grid-cols-3",
						)}
					>
						{blogPosts.map((post) => (
							<RevealItem key={post.slug}>
								<PostCard post={post} />
							</RevealItem>
						))}
					</Reveal>
				</section>
			</main>
			<PeekingBots />
			<SiteFooter />
		</>
	);
}
