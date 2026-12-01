import { createFileRoute } from "@tanstack/react-router";
import { findBlogPost } from "@/blog/posts";
import { markdownResponse } from "@/markdown";

export const Route = createFileRoute("/blog/{$slug}.md")({
	server: {
		handlers: {
			GET: ({ params }) => {
				const post = findBlogPost(params.slug);
				if (!post) return new Response("Not found", { status: 404 });
				return markdownResponse(post.markdown);
			},
		},
	},
});
