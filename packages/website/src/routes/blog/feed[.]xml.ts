import { createFileRoute } from "@tanstack/react-router";
import { blogPosts } from "@/blog/posts";
import { siteLinks } from "@/site-links";
import { blogMeta, fileUrl, pageUrl } from "@/site-meta";

/** Text made safe to sit between XML tags. */
function escapeXml(text: string) {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

/** A day as RSS writes it, at midnight UTC: "Fri, 27 Nov 2026 00:00:00 GMT". */
function rssDate(day: string) {
	return new Date(`${day}T00:00:00Z`).toUTCString();
}

/** The blog's posts as an RSS 2.0 feed, newest first. */
function feedXml() {
	const items = blogPosts.map((post) => {
		const url = pageUrl(`/blog/${post.slug}`);
		return [
			"\t\t<item>",
			`\t\t\t<title>${escapeXml(post.title)}</title>`,
			`\t\t\t<link>${url}</link>`,
			`\t\t\t<guid isPermaLink="true">${url}</guid>`,
			`\t\t\t<pubDate>${rssDate(post.published)}</pubDate>`,
			`\t\t\t<description>${escapeXml(post.description)}</description>`,
			"\t\t</item>",
		].join("\n");
	});
	return [
		'<?xml version="1.0" encoding="UTF-8"?>',
		'<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
		"\t<channel>",
		`\t\t<title>${escapeXml(blogMeta.title)}</title>`,
		`\t\t<link>${pageUrl(siteLinks.blog)}</link>`,
		`\t\t<description>${escapeXml(blogMeta.description)}</description>`,
		`\t\t<atom:link href="${fileUrl(siteLinks.blogFeed)}" rel="self" type="application/rss+xml" />`,
		"\t\t<language>en</language>",
		...items,
		"\t</channel>",
		"</rss>",
		"",
	].join("\n");
}

export const Route = createFileRoute("/blog/feed.xml")({
	server: {
		handlers: {
			GET: () =>
				new Response(feedXml(), {
					headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
				}),
		},
	},
});
