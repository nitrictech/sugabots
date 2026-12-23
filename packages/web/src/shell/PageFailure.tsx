import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { useButtonSize } from "@/ui/primitives/media.ts";
import { Surface } from "@/ui/primitives/surface.tsx";

/**
 * What the router shows in place of a page that failed to download or threw
 * while rendering. A failed download usually reloads the page before this
 * shows, so this is the fallback. It takes the failed page's place only, so
 * the sidebar and lists around it stay, and opening another page clears it.
 *
 * It offers a reload rather than a retry: a browser can keep a failed import
 * for the life of the page, and React's `lazy` keeps the failure too, so
 * rendering the page again would fail the same way.
 */
export function PageFailure() {
	const buttonSize = useButtonSize();
	return (
		// Fills whichever parent the failed page had: the shell's row, a pane's column, or the whole page.
		<Surface className="flex h-full min-w-0 flex-1">
			<EmptyState
				title="This page couldn't load"
				actions={
					<Button size={buttonSize} variant="secondary" onClick={() => window.location.reload()}>
						Reload
					</Button>
				}
			>
				Reload the page to try again.
			</EmptyState>
		</Surface>
	);
}
