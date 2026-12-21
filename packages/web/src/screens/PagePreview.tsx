import { isApiFailure } from "@sugabots/sdk";
import { useOpenPage } from "@/lib/files.ts";
import { LoadFailure } from "@/shell/LoadFailure.tsx";
import { EmptyPage } from "@/shell/Page.tsx";
import { PageTitle } from "@/shell/PageTitle.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Separator } from "@/ui/primitives/separator.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { LoadOutsideRunPage } from "./file-kinds.tsx";
import { HtmlFrame } from "./HtmlFrame.tsx";

/** Keep the preview label outside the frame, since a page can imitate the app. */
export function PagePreview({ token }: { token: string }) {
	const { data: page, error, refetch } = useOpenPage(token);
	if (error) {
		if (isApiFailure(error) && error._tag === "NotFound") {
			return (
				<EmptyPage title="Page unavailable" page="fill">
					The address may have expired or you may no longer have access. Open the file again in
					Sugabots.
				</EmptyPage>
			);
		}
		return <LoadFailure title="Couldn't load page" error={error} retry={refetch} />;
	}
	if (!page) return <PageTitle title="HTML preview" />;
	const preview = <HtmlFrame at={{ url: page.url }} html={page.html} title={page.title} fill />;
	return (
		<Stack className="h-full">
			<PageTitle title={page.title} />
			<header className="px-4 py-3">
				<Row gap={3}>
					<Text size="sm" weight="medium" className="shrink-0">
						HTML preview
					</Text>
					<Text size="sm" tone="muted" className="truncate">
						{page.title}
					</Text>
				</Row>
			</header>
			<Separator />
			{page.outsideRun ? (
				<LoadOutsideRunPage source={page.outsideRun}>{preview}</LoadOutsideRunPage>
			) : (
				preview
			)}
		</Stack>
	);
}
