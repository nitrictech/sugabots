import { createFileRoute, notFound } from "@tanstack/react-router";
import { DocsArticle } from "@/docs/components/docs-article";
import { findDocPage } from "@/docs/pages";

export const Route = createFileRoute("/docs/$slug")({
	loader: ({ params }) => {
		const page = findDocPage(params.slug);
		if (!page) throw notFound();
		return { title: page.title, description: page.description };
	},
	head: ({ loaderData }) => ({
		meta: loaderData && [
			{ title: `${loaderData.title} | Sugabots docs` },
			{ name: "description", content: loaderData.description },
			{ property: "og:title", content: `${loaderData.title} | Sugabots docs` },
			{ property: "og:description", content: loaderData.description },
		],
	}),
	component: DocsPage,
});

function DocsPage() {
	const { slug } = Route.useParams();
	// The loader has already turned an unknown slug away.
	const page = findDocPage(slug);
	// Keyed by page, so moving to another page starts it fresh: Copy page's feedback is for the page it copied.
	return page ? <DocsArticle key={page.slug} page={page} /> : null;
}
