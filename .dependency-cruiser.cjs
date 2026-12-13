/**
 * Which packages each package may import, from `lint/package-layers.ts`,
 * checked by `bun run lint`, which runs this under Bun so it can read
 * TypeScript.
 *
 * The check only sees imports. It misses two kinds of edge between packages,
 * both allowed today, so check them by hand when changing these rules:
 * - Vite's `import.meta.glob`, as the website reads `packages/docs`'s pages with
 *   in `packages/website/src/docs/pages.ts`.
 * - A `declare module` that adds to another package's types, as
 *   `packages/server/src/auth/middleware.ts` does to the contracts' middleware.
 */
const { readFileSync } = require("node:fs");
const { join, posix } = require("node:path");
const { mayDependOn } = require("./lint/package-layers.ts");

/** The stored events, which the server's composition root builds the event bus over. */
const eventStore = "packages/core/src/database/events/store\\.ts";

const packageRules = Object.entries(mayDependOn).map(([name, allowed]) => ({
	name: `${name}-imports-only-its-layers`,
	comment: `${name} may import ${allowed.length > 0 ? allowed.join(", ") : "no package of ours"}.`,
	severity: "error",
	from: { path: `^packages/${name}/` },
	to: {
		path: "^packages/",
		pathNot: `^packages/(${[name, ...allowed].join("|")})/`,
	},
}));

const replacementGuide = "packages/web/src/ui/components/to-replace.md";
// Each one's file, from the guide's link to it, as a path under the web app's `src` without its
// extension, such as `ui/primitives/note`.
const componentsToReplace = Array.from(
	readFileSync(join(__dirname, replacementGuide), "utf8").matchAll(
		/^\| \[[a-z0-9-]+\.tsx?\]\(([^)]+)\.tsx?\)/gm,
	),
	([, link]) => posix.join("ui/components", link),
);
// The website also uses @/. Only the web app defines @/ui.
const webSource = "(?:packages/web/src|@)";
const uiLayersMayImport = {
	tokens: ["tokens"],
	primitives: ["tokens", "primitives"],
	patterns: ["tokens", "primitives", "patterns"],
};
const packagesNamedByRules = [
	"@base-ui/react",
	"@tanstack/react-router",
	"@tanstack/react-query",
	"lucide-react",
];
/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
	forbidden: [
		...packageRules,
		{
			name: "ui-no-imports-of-components-to-replace",
			comment: `Use the shadcn replacement listed in ${replacementGuide}.`,
			severity: "error",
			from: {
				path: "^packages/web/src/(.+)\\.tsx?$",
				pathNot: "\\.stories\\.[cm]?[jt]sx?$",
			},
			to: {
				path: `^${webSource}/(${componentsToReplace.join("|")})(?:\\.ts|\\.tsx)?$`,
				// $1 is the importing file's path under `src`, without its extension.
				pathNot: `^${webSource}/$1(?:\\.ts|\\.tsx)?$`,
			},
		},
		...Object.entries(uiLayersMayImport).map(([layer, allowed]) => ({
			name: `ui-${layer}-imports-only-${allowed.join("-and-")}`,
			comment: `packages/web/src/ui/${layer} may import ${allowed.map((name) => `ui/${name}`).join(" and ")}.`,
			severity: "error",
			from: {
				path: `^packages/web/src/ui/${layer}/`,
			},
			to: { path: `^${webSource}/ui/`, pathNot: `^${webSource}/ui/(?:${allowed.join("|")})/` },
		})),
		{
			name: "ui-imports-nothing-from-the-app",
			comment:
				"The design system knows nothing of the app: nothing in packages/web/src/ui imports the rest of src, the SDK, the contracts, TanStack Router or TanStack Query. The app passes in what a component shows.",
			severity: "error",
			from: {
				path: "^packages/web/src/ui/",
				// The untracked shadcn examples use Storybook's adapters for upstream hooks.
				pathNot: "^packages/web/src/ui/primitives/examples/",
			},
			to: {
				path: [
					`^${webSource}/(?!ui/)`,
					"^packages/(?:sdk|contracts)/",
					"^@sugabots/(?:sdk|contracts)(?:/|$)",
					"(?:^|/)@tanstack/react-(?:router|query)(?:/|$)",
				],
			},
		},
		{
			name: "web-no-lucide",
			comment: "Use @nitric/suga-icons in the web app, including shadcn primitives and stories.",
			severity: "error",
			from: { path: "^packages/web/" },
			to: { path: "(?:^|/)lucide-react(?:/|$)" },
		},
		{
			name: "ui-base-ui-only-in-primitives",
			comment:
				"Only packages/web/src/ui/primitives uses Base UI. Everything else in the web app composes the primitives.",
			severity: "error",
			from: {
				path: "^packages/web/",
				pathNot: "^packages/web/src/ui/primitives/",
			},
			to: { path: "(?:^|/)@base-ui/react(?:/|$)" },
		},
		{
			name: "no-circular-patterns",
			severity: "error",
			comment: "Patterns can compose other patterns. Move shared parts out of a cycle.",
			from: { path: "^packages/web/src/ui/patterns/" },
			to: { circular: true },
		},
		{
			name: "packages-declare-what-they-import",
			comment:
				"Each package resolves only the packages of ours its package.json declares, so one it may not import can't be reached by leaving it out.",
			severity: "error",
			from: { path: "^packages/" },
			to: { couldNotResolve: true, path: "^@sugabots/" },
		},
		{
			name: "entrypoints-call-operations-not-stores",
			comment:
				"The server and the bot loop reach core through its operations and entrypoint services. A store writes without proof, so only core, its tests and the seeds call one.",
			severity: "error",
			from: {
				path: "^packages/(server|bot-loop)/src/",
				pathNot: "(\\.test\\.ts|\\.test-support\\.ts|/testing\\.ts)$",
			},
			to: {
				path: "^packages/core/src/(.*/store/|.*/store\\.ts$|.*[a-z]-store\\.ts$)",
				pathNot: ["/blob-store/", `^${eventStore}$`],
			},
		},
		{
			name: "only-the-server-composes-the-event-store",
			comment:
				"The event store is infrastructure the server's composition root builds the bus over. Nothing else outside core reads or writes it directly.",
			severity: "error",
			from: {
				path: "^packages/(server|bot-loop)/src/",
				pathNot: [
					"^packages/server/src/index\\.ts$",
					"(\\.test\\.ts|\\.test-support\\.ts|/testing\\.ts)$",
				],
			},
			to: { path: `^${eventStore}$` },
		},
	],
	options: {
		// TypeScript 7 has no JavaScript API to parse with, so swc parses, keeping
		// type-only imports as edges. Its syntax tree walker can't read `using`
		// declarations, so the repo doesn't use them.
		parser: "swc",
		doNotFollow: { path: "node_modules" },
		// Packages stay out of the graph, but for those a rule names.
		exclude: {
			path: `^(?!.*node_modules/(?:${packagesNamedByRules.join("|")})/).*(^|/)(node_modules|dist|build|storybook-static)/`,
		},
		combinedDependencies: true,
		enhancedResolveOptions: {
			exportsFields: ["exports"],
			conditionNames: ["import", "default", "types"],
			extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".d.ts"],
			mainFields: ["module", "main", "types"],
		},
	},
};
