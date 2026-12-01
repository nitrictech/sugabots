import { createFileRoute, notFound } from "@tanstack/react-router";
import { cn } from "cn";
import { Clock3Icon } from "lucide-react";
import { motion } from "motion/react";
import { Author } from "@/blog/components/post-card";
import { ShareButtons } from "@/blog/components/share-buttons";
import { findBlogPost, publishedDate } from "@/blog/posts";
import { Reveal, RevealItem, riseIn } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { proseComponents } from "@/docs/components/prose";
import { siteColumn } from "@/layout";
import { pageUrl } from "@/site-meta";

export const Route = createFileRoute("/blog/$slug")({
	loader: ({ params }) => {
		const post = findBlogPost(params.slug);
		if (!post) throw notFound();
		return { title: post.title, description: post.description };
	},
	head: ({ loaderData }) => ({
		meta: loaderData && [
			{ title: `${loaderData.title} | Sugabots blog` },
			{ name: "description", content: loaderData.description },
			{ property: "og:title", content: `${loaderData.title} | Sugabots blog` },
			{ property: "og:description", content: loaderData.description },
			{ property: "og:type", content: "article" },
		],
	}),
	component: BlogPostPage,
});

/** The post's column, the same width in its head and its body. */
const postColumn = "mx-auto max-w-3xl";

/**
 * A post: its title, when it was published and how long it takes to read,
 * who wrote it beside ways to share it, and then its words in one readable
 * column under a rule.
 */
function BlogPostPage() {
	const { slug } = Route.useParams();
	// The loader has already turned an unknown slug away.
	const post = findBlogPost(slug);
	if (!post) return null;
	const { Content } = post;

	return (
		<>
			<main>
				<header className={siteColumn}>
					{/* Keyed so each post's head plays in as it arrives. */}
					<Reveal key={slug} className={cn(postColumn, "flex flex-col pt-14 sm:pt-20")}>
						<motion.h1
							variants={riseIn}
							className="text-4xl sm:text-5xl lg:text-6xl/none font-bold tracking-tight text-balance"
						>
							{post.title}
						</motion.h1>
						<RevealItem className="mt-6 flex items-center justify-between gap-4 font-mono text-xs text-landing-muted">
							<time dateTime={post.published}>{publishedDate(post.published)}</time>
							<span className="flex items-center gap-2">
								<Clock3Icon aria-hidden className="size-3.5" />
								{post.readingMinutes} min read
							</span>
						</RevealItem>
						<RevealItem className="mt-10 flex items-center justify-between gap-4 border-t border-landing-line py-4">
							<Author className="text-sm text-landing-secondary" />
							<ShareButtons url={pageUrl(`/blog/${post.slug}`)} title={post.title} />
						</RevealItem>
					</Reveal>
				</header>
				<div className="border-t border-landing-line">
					<article className={siteColumn}>
						<div className={cn(postColumn, "py-10 text-lg sm:py-14")}>
							<Content components={proseComponents} />
						</div>
					</article>
				</div>
			</main>
			<SiteFooter />
		</>
	);
}
