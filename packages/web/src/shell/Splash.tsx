import { PageTitle } from "@/shell/PageTitle.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";

/** Keep the app name in the tab while a page loads. */
export function Splash() {
	return (
		<Surface className="h-full">
			<PageTitle />
		</Surface>
	);
}
