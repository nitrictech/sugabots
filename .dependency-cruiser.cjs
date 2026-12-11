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
// The web app's files that already used one when this rule was added. Take a file off once it uses
// none, and never add one.
const filesStillUsingComponentsToReplace = [
	"packages/web/src/api.test-support.tsx",
	"packages/web/src/lib/route.test-support.tsx",
	"packages/web/src/lib/search-filter.test.tsx",
	"packages/web/src/main.tsx",
	"packages/web/src/screens/AutomationMoreMenu.tsx",
	"packages/web/src/screens/AutomationPanel.tsx",
	"packages/web/src/screens/AutomationRepository.tsx",
	"packages/web/src/screens/AutomationRun.tsx",
	"packages/web/src/screens/AutomationTriggerKinds.tsx",
	"packages/web/src/screens/AutomationWebhook.tsx",
	"packages/web/src/screens/AutomationsStage.tsx",
	"packages/web/src/screens/BotSettingsPage.tsx",
	"packages/web/src/screens/BotsWithoutModelNotice.tsx",
	"packages/web/src/screens/ChatComposer.tsx",
	"packages/web/src/screens/ChatHeader.tsx",
	"packages/web/src/screens/ChatMessages.tsx",
	"packages/web/src/screens/ChatPane.tsx",
	"packages/web/src/screens/ComputerSettings.tsx",
	"packages/web/src/screens/ConnectorPage.tsx",
	"packages/web/src/screens/ConnectorsNotice.tsx",
	"packages/web/src/screens/ConnectorsSettings.tsx",
	"packages/web/src/screens/DesktopViewer.tsx",
	"packages/web/src/screens/DetailsPanel.tsx",
	"packages/web/src/screens/FileCards.tsx",
	"packages/web/src/screens/FileChatPanel.tsx",
	"packages/web/src/screens/FileChatSuggestions.tsx",
	"packages/web/src/screens/Files.tsx",
	"packages/web/src/screens/GitHubConnect.tsx",
	"packages/web/src/screens/LayoutPicker.tsx",
	"packages/web/src/screens/LiveDocumentBlocks.tsx",
	"packages/web/src/screens/LiveDocumentOutline.tsx",
	"packages/web/src/screens/LiveFileEditor.tsx",
	"packages/web/src/screens/MarkdownLink.tsx",
	"packages/web/src/screens/MemberList.tsx",
	"packages/web/src/screens/MentionCard.tsx",
	"packages/web/src/screens/MessageFiles.tsx",
	"packages/web/src/screens/MessageReactions.tsx",
	"packages/web/src/screens/ParticipantAvatar.tsx",
	"packages/web/src/screens/ParticipantFaces.tsx",
	"packages/web/src/screens/ProjectChatMenu.tsx",
	"packages/web/src/screens/ProjectComputerSettings.tsx",
	"packages/web/src/screens/ProviderSettings.tsx",
	"packages/web/src/screens/ProviderSignIn.tsx",
	"packages/web/src/screens/SettingsLayout.tsx",
	"packages/web/src/screens/SidePanel.tsx",
	"packages/web/src/screens/SlideStrip.tsx",
	"packages/web/src/screens/TimeZoneDialog.tsx",
	"packages/web/src/screens/ToolApprovalCard.tsx",
	"packages/web/src/screens/TypingIndicator.tsx",
	"packages/web/src/screens/UsageSettings.tsx",
	"packages/web/src/screens/WorkspaceMemberSettings.tsx",
	"packages/web/src/screens/WorkspaceSettings.tsx",
	"packages/web/src/screens/WorkspaceSetup.tsx",
	"packages/web/src/screens/box-outlines.tsx",
	"packages/web/src/screens/emoji-picker.tsx",
	"packages/web/src/screens/live-document-text.tsx",
	"packages/web/src/screens/live-document.test.tsx",
	"packages/web/src/screens/live-editor-overlays.tsx",
	"packages/web/src/screens/live-editor.tsx",
	"packages/web/src/screens/member-avatar.test.tsx",
	"packages/web/src/screens/tool-access.tsx",
	"packages/web/src/shell/AccountMenu.tsx",
	"packages/web/src/shell/Approvals.tsx",
	"packages/web/src/shell/Automations.tsx",
	"packages/web/src/shell/IconRail.tsx",
	"packages/web/src/shell/MobileHome.tsx",
	"packages/web/src/shell/MobileTabBar.tsx",
	"packages/web/src/shell/NewBot.tsx",
	"packages/web/src/shell/NewProject.tsx",
	"packages/web/src/shell/NotificationsPrompt.tsx",
	"packages/web/src/shell/OwnerSidebar.tsx",
	"packages/web/src/shell/OwnerWork.tsx",
	"packages/web/src/shell/SearchDialog.tsx",
	"packages/web/src/shell/SidebarBot.tsx",
	"packages/web/src/shell/SidebarProject.tsx",
	"packages/web/src/shell/Stage.tsx",
	"packages/web/src/shell/You.tsx",
	"packages/web/src/shell/attention-dot.tsx",
	"packages/web/src/ui/patterns/dialog-form.tsx",
	"packages/web/src/ui/patterns/search-field.test.tsx",
	"packages/web/src/ui/patterns/settings-page.tsx",
	"packages/web/src/ui/primitives/fold-section.tsx",
	"packages/web/src/ui/primitives/icon-button.tsx",
	"packages/web/src/ui/primitives/toast.test.tsx",
];
// The resolver leaves the web app's @/ alias unresolved, so match it alongside resolved paths.
const webSource = "(?:packages/web/src|@)";

/**
 * Each layer of the web app's `ui`, by its folder, and the layers its files may import: those
 * beneath it, and for tokens and primitives their own, but a pattern no other pattern. The app,
 * outside `ui`, may import any of them.
 */
const uiLayersMayImport = {
	tokens: ["tokens"],
	primitives: ["tokens", "primitives"],
	patterns: ["tokens", "primitives"],
};
// The ui files that already imported a layer theirs may not when the rules were added. Take a file
// off once it imports none, and never add one.
const uiFilesImportingOutsideTheirLayers = [
	"packages/web/src/ui/patterns/dialog-form.tsx",
	"packages/web/src/ui/patterns/letter-tile.tsx",
	"packages/web/src/ui/patterns/settings-page.tsx",
	"packages/web/src/ui/primitives/icon-button.tsx",
];
// The ui files that already imported the app when the rule was added. Take a file off once it
// imports none of it, and never add one.
const uiFilesImportingTheApp = [
	"packages/web/src/ui/patterns/dialog-form.tsx",
	"packages/web/src/ui/patterns/settings-page.tsx",
];
// The web app's files outside `ui/primitives` that already imported Base UI when the rule was
// added. Take a file off once it imports none, and never add one.
const filesStillImportingBaseUi = [
	"packages/web/src/lib/back-navigation.ts",
	"packages/web/src/lib/resource-owner.tsx",
	"packages/web/src/screens/BotSettingsPage.tsx",
	"packages/web/src/screens/ConnectorsSettings.tsx",
	"packages/web/src/screens/DetailsPanel.tsx",
	"packages/web/src/screens/LayoutPicker.tsx",
	"packages/web/src/screens/MentionCard.tsx",
	"packages/web/src/screens/SettingsLayout.tsx",
	"packages/web/src/screens/emoji-picker-popover.tsx",
	"packages/web/src/shell/Automations.tsx",
	"packages/web/src/shell/IconRail.tsx",
	"packages/web/src/shell/MobileTabBar.tsx",
	"packages/web/src/shell/OwnerSidebar.tsx",
	"packages/web/src/shell/SearchDialog.tsx",
	"packages/web/src/ui/patterns/settings-page.tsx",
];
/**
 * What the ui rules leave out: stories, tests and their support, as this file's other rules leave
 * them out, and shadcn's examples, which are written before Storybook runs and never committed.
 */
const notCheckedByUiRules = [
	"\\.stories\\.[cm]?[jt]sx?$",
	"\\.test\\.[cm]?[jt]sx?$",
	"\\.test-support\\.[cm]?[jt]sx?$",
	"^packages/web/src/ui/primitives/examples/",
];
/** The packages the ui rules name, which the cruise keeps, unfollowed, so a rule sees them imported. */
const packagesNamedByRules = ["@base-ui/react", "@tanstack/react-router", "@tanstack/react-query"];
/** Regular expressions matching each of `files`, and nothing else. */
const exactly = (files) => files.map((file) => `^${file.replaceAll(".", "\\.")}$`);

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
	forbidden: [
		...packageRules,
		{
			name: "no-new-imports-of-components-to-replace",
			comment: `Use the shadcn replacement listed in ${replacementGuide}.`,
			severity: "error",
			from: {
				path: "^packages/web/src/(?:([a-z0-9/-]+)\\.tsx?$|)",
				pathNot: ["\\.stories\\.[cm]?[jt]sx?$", ...exactly(filesStillUsingComponentsToReplace)],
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
				pathNot: [...notCheckedByUiRules, ...exactly(uiFilesImportingOutsideTheirLayers)],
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
				pathNot: [...notCheckedByUiRules, ...exactly(uiFilesImportingTheApp)],
			},
			to: {
				path: [
					`^${webSource}/(?!ui/)`,
					"^packages/(?:sdk|contracts)/",
					"(?:^|/)node_modules/@tanstack/react-(?:router|query)/",
				],
			},
		},
		{
			name: "base-ui-only-in-ui-primitives",
			comment:
				"Only packages/web/src/ui/primitives uses Base UI. Everything else in the web app composes the primitives.",
			severity: "error",
			from: {
				path: "^packages/web/",
				pathNot: [
					"^packages/web/src/ui/primitives/",
					...notCheckedByUiRules,
					...exactly(filesStillImportingBaseUi),
				],
			},
			to: { path: "(?:^|/)node_modules/@base-ui/react/" },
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
