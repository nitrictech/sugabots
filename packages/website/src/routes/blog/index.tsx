import { createFileRoute, Link } from "@tanstack/react-router";
import { ArrowRightIcon } from "lucide-react";
import { motion } from "motion/react";
import { blogPosts, publishedDate } from "@/blog/posts";
import { Reveal, RevealItem, riseIn } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { pageHeading, pageIntro, pageTop, siteColumn } from "@/layout";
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
 * The blog's posts, newest first, between hairline rules: each its day, its
 * title and its line, ending in an arrow that brightens under the pointer.
 */
function BlogHome() {
	return (
		<>
			<main className={siteColumn}>
				<section className={pageTop}>
					<Reveal delay={0.1} className="flex flex-col items-start gap-7">
						<motion.h1 variants={riseIn} className={pageHeading}>
							Blog
						</motion.h1>
						<motion.p variants={riseIn} className={pageIntro}>
							{blogMeta.description}
						</motion.p>
					</Reveal>
				</section>
				<Reveal className="flex flex-col pt-20 pb-24 sm:pt-28">
					{blogPosts.map((post) => (
						<RevealItem key={post.slug} className="border-t border-landing-rule last:border-b">
							<Link
								to="/blog/$slug"
								params={{ slug: post.slug }}
								className="group grid gap-x-12 gap-y-2 py-8 outline-none lg:grid-cols-3"
							>
								<time
									dateTime={post.published}
									className="text-sm text-muted-foreground tabular-nums lg:pt-1.5"
								>
									{publishedDate(post.published)}
								</time>
								<span className="flex items-start gap-6 lg:col-span-2">
									<span className="flex min-w-0 flex-1 flex-col gap-2">
										<span className="text-2xl/tight font-semibold tracking-tight text-balance decoration-landing-rule decoration-1 underline-offset-6 group-hover:underline group-focus-visible:underline">
											{post.title}
										</span>
										<span className="max-w-xl text-base/normal text-pretty text-muted-foreground">
											{post.description}
										</span>
									</span>
									<ArrowRightIcon
										aria-hidden
										className="mt-2 size-4 shrink-0 text-landing-faint transition group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none"
									/>
								</span>
							</Link>
						</RevealItem>
					))}
				</Reveal>
			</main>
			<SiteFooter />
		</>
	);
}
