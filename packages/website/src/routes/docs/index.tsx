import { createFileRoute } from "@tanstack/react-router";
import { DocsPageLayout } from "@/docs/components/docs-article";
import { docsComponents } from "@/docs/components/mdx-components";
import GettingStarted from "@/docs/home.mdx";
import { docsMeta, gettingStartedMeta } from "@/site-meta";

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

/** The docs' home: how to start, beside the list of every page. */
function DocsHome() {
	return (
		<DocsPageLayout title={gettingStartedMeta.title} description={gettingStartedMeta.description}>
			<GettingStarted components={docsComponents} />
		</DocsPageLayout>
	);
}
