import { join } from "node:path";
import type { WebContents } from "electron";

/** The app's own pages, each built from `src/<page>/` with its own preload. */
export type LocalPage = "setup" | "this-computer" | "unreachable";

/** The preloads built from `src/<name>/preload.ts`: each local page's, and the one a server's page gets. */
type Preload = LocalPage | "server-page";

export function localPreload(name: Preload): string {
	return join(import.meta.dirname, `../preload/${name}-preload.cjs`);
}

export function loadLocalPage(
	webContents: WebContents,
	page: LocalPage,
	query: Record<string, string> = {},
): Promise<void> {
	// electron-vite's dev server, which reloads a page when its source changes.
	const devServer = process.env.ELECTRON_RENDERER_URL;
	if (devServer) {
		return webContents.loadURL(`${devServer}/${page}/page.html?${new URLSearchParams(query)}`);
	}
	return webContents.loadFile(join(import.meta.dirname, `../renderer/${page}/page.html`), {
		query,
	});
}
