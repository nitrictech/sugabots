import { createFileRoute } from "@tanstack/react-router";
import { blogPosts, publishedDate } from "@/blog/posts";
import { markdownPath, markdownResponse } from "@/markdown";
import { blogMeta, fileUrl } from "@/site-meta";

/** The blog's index as Markdown: every post, newest first, linking to its own Markdown version. */
function blogIndexMarkdown() {
	const posts = blogPosts.map(
		(post) =>
			`- [${post.title}](${fileUrl(markdownPath(`/blog/${post.slug}`))}) (${publishedDate(post.published)}): ${post.description}`,
	);
	return [`# ${blogMeta.title}`, "", blogMeta.description, "", ...posts, ""].join("\n");
}

export const Route = createFileRoute("/blog.md")({
	server: { handlers: { GET: () => markdownResponse(blogIndexMarkdown()) } },
});
