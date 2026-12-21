import { PAGE_VIEWER_PATH } from "@sugabots/contracts/file-pages";
import { createRoute } from "@tanstack/react-router";
import { Splash } from "@/shell/Splash.tsx";
import { lazyNamed } from "./lazy-screen.tsx";
import { requireSignedIn, rootRoute } from "./root.tsx";
import { optionalString } from "./search.ts";

const PagePreview = lazyNamed(() => import("@/screens/PagePreview.tsx"), "PagePreview");

/** Opening a page address on its own requires the viewer's session. */
export const pageRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: PAGE_VIEWER_PATH,
	validateSearch: (search) => ({ token: optionalString(search.token) ?? "" }),
	beforeLoad: requireSignedIn,
	pendingComponent: Splash,
	component: () => {
		const { token } = pageRoute.useSearch();
		return <PagePreview key={token} token={token} />;
	},
});
