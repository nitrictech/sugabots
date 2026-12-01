import { type AvatarParts, StillBotFace, SugabotsMark } from "@sugabots/avatars";
import { Link } from "@tanstack/react-router";
import { cn } from "cn";
import { type BlogPost, publishedDate } from "@/blog/posts";

/** The bots that peek into the covers' corners; each post shows three of them in a row. */
const coverBots: readonly AvatarParts[] = [
	{ color: "purple", eyes: "pill", shape: "hexagon" },
	{ color: "sky", eyes: "arc", shape: "pebble" },
	{ color: "green", eyes: "dot", shape: "leaf" },
	{ color: "amber", eyes: "wink", shape: "bowl" },
	{ color: "orange", eyes: "square", shape: "ghost" },
	{ color: "rose", eyes: "dot", shape: "flower" },
	{ color: "pink", eyes: "arc", shape: "star" },
];

/** Three neighbouring cover bots, picked by the slug, so a post keeps its bots and posts differ. */
function botsFor(slug: string) {
	let hash = 0;
	for (const character of slug) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
	return [0, 1, 2].map((offset) => coverBots[(hash + offset) % coverBots.length] as AvatarParts);
}

/** Who wrote a post: for now, every post is the team's. */
export function Author({ className }: { className?: string }) {
	return (
		<span className={cn("flex items-center gap-2", className)}>
			<SugabotsMark className="size-5" />
			Sugabots team
		</span>
	);
}

/**
 * A post's cover: its title over a field of dots that fades in from one
 * corner, where three bots peek up from the edge.
 */
export function PostCover({ post, className }: { post: BlogPost; className?: string }) {
	const [small, large, medium] = botsFor(post.slug);
	return (
		<div
			aria-hidden
			className={cn(
				"relative aspect-2/1 overflow-hidden rounded-xl border border-landing-line bg-landing-card",
				className,
			)}
		>
			<div className="absolute inset-0 bg-cover-dots" />
			<p className="absolute top-1/2 left-6 w-3/5 -translate-y-1/2 text-xl/tight font-medium tracking-tight text-balance text-landing-text-strong sm:left-7">
				{post.title}
			</p>
			<div className="absolute right-5 bottom-0 flex items-end gap-1 sm:right-7">
				{small && <StillBotFace {...small} className="size-9 translate-y-1/4" />}
				{large && <StillBotFace {...large} className="size-15 translate-y-1/4" />}
				{medium && <StillBotFace {...medium} className="size-11 translate-y-1/4" />}
			</div>
		</div>
	);
}

/** A post on the blog's index: its cover, its title, and who wrote it when. */
export function PostCard({ post }: { post: BlogPost }) {
	return (
		<Link
			to="/blog/$slug"
			params={{ slug: post.slug }}
			className="group flex flex-col gap-4 outline-none"
		>
			<PostCover
				post={post}
				className="transition-colors group-hover:border-landing-control group-focus-visible:border-landing-control-hover"
			/>
			<span className="text-lg/snug font-semibold text-balance decoration-landing-rule decoration-1 underline-offset-4 group-hover:underline group-focus-visible:underline">
				{post.title}
			</span>
			<span className="flex items-center gap-2 text-sm text-landing-muted">
				<Author />
				<span aria-hidden>·</span>
				<time dateTime={post.published} className="tabular-nums">
					{publishedDate(post.published)}
				</time>
			</span>
		</Link>
	);
}
