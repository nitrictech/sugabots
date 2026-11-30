import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { cn } from "cn";
import { ArrowLeftIcon } from "lucide-react";
import { motion } from "motion/react";
import { findBlogPost, publishedDate } from "@/blog/posts";
import { Reveal, riseIn } from "@/components/reveal";
import { SiteFooter } from "@/components/site-footer";
import { proseComponents } from "@/docs/components/prose";
import { pageTop, siteColumn } from "@/layout";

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

/** The way back to every post, over a post and under it. */
function AllPosts() {
	return (
		<Link
			to="/blog"
			className="flex w-fit items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
		>
			<ArrowLeftIcon aria-hidden className="size-3.5" />
			All posts
		</Link>
	);
}

/** A post: its day and title, then its words in one readable column, set larger than the docs'. */
function BlogPostPage() {
	const { slug } = Route.useParams();
	// The loader has already turned an unknown slug away.
	const post = findBlogPost(slug);
	if (!post) return null;
	const { Content } = post;

	return (
		<>
			<main className={siteColumn}>
				<article className={cn(pageTop, "mx-auto max-w-2xl pb-24")}>
					<AllPosts />
					{/* Keyed so each post's head plays in as it arrives. */}
					<Reveal key={slug} className="flex flex-col gap-5 pt-12 pb-6">
						<motion.time
							variants={riseIn}
							dateTime={post.published}
							className="text-sm text-muted-foreground tabular-nums"
						>
							{publishedDate(post.published)}
						</motion.time>
						<motion.h1
							variants={riseIn}
							className="text-4xl lg:text-5xl/tight font-bold tracking-tight text-balance"
						>
							{post.title}
						</motion.h1>
					</Reveal>
					<div className="text-lg">
						<Content components={proseComponents} />
					</div>
					<div className="mt-16 border-t border-landing-rule pt-8">
						<AllPosts />
					</div>
				</article>
			</main>
			<SiteFooter />
		</>
	);
}
