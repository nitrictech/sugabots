import { resolve } from "node:path";
import { defineConfig } from "electron-vite";

export default defineConfig({
	main: {
		build: { rolldownOptions: { input: { main: "src/main.ts" } } },
	},
	preload: {
		build: {
			rolldownOptions: {
				input: {
					"server-page-preload": "src/server-page/preload.ts",
					"setup-preload": "src/setup/preload.ts",
					"this-computer-preload": "src/this-computer/preload.ts",
					"unreachable-preload": "src/unreachable/preload.ts",
				},
				// Electron runs a sandboxed preload as a classic script, never as an ES module.
				output: { format: "cjs", entryFileNames: "[name].cjs" },
			},
		},
	},
	renderer: {
		root: "src",
		build: {
			rolldownOptions: {
				input: {
					setup: resolve(import.meta.dirname, "src/setup/page.html"),
					"this-computer": resolve(import.meta.dirname, "src/this-computer/page.html"),
					unreachable: resolve(import.meta.dirname, "src/unreachable/page.html"),
				},
			},
		},
	},
});
