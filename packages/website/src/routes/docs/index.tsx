import { createFileRoute } from "@tanstack/react-router";
import { DocsArticle } from "@/docs/components/docs-article";
import { docPages } from "@/docs/pages";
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

/** The docs open on their first page, as a reader starting at the top would. */
function DocsHome() {
	const [firstPage] = docPages;
	return firstPage ? <DocsArticle page={firstPage} /> : null;
}
