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
const { join } = require("node:path");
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
const componentsToReplace = Array.from(
	readFileSync(join(__dirname, replacementGuide), "utf8").matchAll(
		/^\| \[([a-z0-9-]+)\.tsx?\]\(/gm,
	),
	([, name]) => name,
);
// The web app's files that already used one when this rule was added. Take a file off once it uses
// none, and never add one.
const filesStillUsingComponentsToReplace = [
	"packages/web/src/api.test-support.tsx",
	"packages/web/src/lib/route.test-support.tsx",
	"packages/web/src/main.tsx",
	"packages/web/src/routes/bots.tsx",
	"packages/web/src/routes/chat.tsx",
	"packages/web/src/routes/connector-returns.tsx",
	"packages/web/src/routes/projects.tsx",
	"packages/web/src/routes/root.tsx",
	"packages/web/src/routes/workspace.tsx",
	"packages/web/src/screens/ApprovalPage.tsx",
	"packages/web/src/screens/AutomationEditing.tsx",
	"packages/web/src/screens/AutomationEditor.tsx",
	"packages/web/src/screens/AutomationMoreMenu.tsx",
	"packages/web/src/screens/AutomationPanel.tsx",
	"packages/web/src/screens/AutomationRepository.tsx",
	"packages/web/src/screens/AutomationRun.tsx",
	"packages/web/src/screens/AutomationTriggerKinds.tsx",
	"packages/web/src/screens/AutomationTriggers.tsx",
	"packages/web/src/screens/AutomationWebhook.tsx",
	"packages/web/src/screens/AutomationWebhookFilter.tsx",
	"packages/web/src/screens/AutomationsStage.tsx",
	"packages/web/src/screens/BotRestrictions.tsx",
	"packages/web/src/screens/BotSettingsPage.tsx",
	"packages/web/src/screens/BotsWithoutModelNotice.tsx",
	"packages/web/src/screens/ChatBeside.tsx",
	"packages/web/src/screens/ChatComposer.tsx",
	"packages/web/src/screens/ChatHeader.tsx",
	"packages/web/src/screens/ChatMessages.tsx",
	"packages/web/src/screens/ChatMinimap.tsx",
	"packages/web/src/screens/ChatPane.tsx",
	"packages/web/src/screens/ComposerAttachments.tsx",
	"packages/web/src/screens/ComputerButton.tsx",
	"packages/web/src/screens/ComputerDisk.tsx",
	"packages/web/src/screens/ComputerNetworkSettings.tsx",
	"packages/web/src/screens/ComputerSettings.tsx",
	"packages/web/src/screens/ComputerSheet.tsx",
	"packages/web/src/screens/ConnectorPage.tsx",
	"packages/web/src/screens/Connectors.tsx",
	"packages/web/src/screens/ConnectorsNotice.tsx",
	"packages/web/src/screens/ConnectorsSettings.tsx",
	"packages/web/src/screens/DesktopViewer.tsx",
	"packages/web/src/screens/DetailsPanel.tsx",
	"packages/web/src/screens/EditSubmissionStatus.tsx",
	"packages/web/src/screens/FileCards.tsx",
	"packages/web/src/screens/FileChatPanel.tsx",
	"packages/web/src/screens/FileChatSuggestions.tsx",
	"packages/web/src/screens/Files.tsx",
	"packages/web/src/screens/GitHubConnect.tsx",
	"packages/web/src/screens/LayoutPicker.tsx",
	"packages/web/src/screens/LiveDeck.tsx",
	"packages/web/src/screens/LiveDocumentBlocks.tsx",
	"packages/web/src/screens/LiveDocumentOutline.tsx",
	"packages/web/src/screens/LiveFileEditor.tsx",
	"packages/web/src/screens/MarkdownLink.tsx",
	"packages/web/src/screens/MemberList.tsx",
	"packages/web/src/screens/MentionCard.tsx",
	"packages/web/src/screens/MessageFiles.tsx",
	"packages/web/src/screens/MessageReactions.tsx",
	"packages/web/src/screens/ModelChoiceList.tsx",
	"packages/web/src/screens/ModelsSettings.tsx",
	"packages/web/src/screens/NotificationsSettings.tsx",
	"packages/web/src/screens/ParticipantAvatar.tsx",
	"packages/web/src/screens/ParticipantFaces.tsx",
	"packages/web/src/screens/ProjectChatMenu.tsx",
	"packages/web/src/screens/ProjectComputerNetworkSettings.tsx",
	"packages/web/src/screens/ProjectComputerSettings.tsx",
	"packages/web/src/screens/ProjectSettings.tsx",
	"packages/web/src/screens/ProviderSettings.tsx",
	"packages/web/src/screens/ProviderSignIn.tsx",
	"packages/web/src/screens/ResourceSettings.tsx",
	"packages/web/src/screens/RoutineSchedule.tsx",
	"packages/web/src/screens/SettingsLayout.tsx",
	"packages/web/src/screens/SidePanel.tsx",
	"packages/web/src/screens/SlideStrip.tsx",
	"packages/web/src/screens/TimeZoneDialog.tsx",
	"packages/web/src/screens/ToolApprovalCard.tsx",
	"packages/web/src/screens/ToolLine.tsx",
	"packages/web/src/screens/TypingIndicator.tsx",
	"packages/web/src/screens/UsageSettings.tsx",
	"packages/web/src/screens/WebSearchSettings.tsx",
	"packages/web/src/screens/WorkspaceMemberSettings.tsx",
	"packages/web/src/screens/WorkspaceSettings.tsx",
	"packages/web/src/screens/WorkspaceSetup.tsx",
	"packages/web/src/screens/box-outlines.tsx",
	"packages/web/src/screens/live-document-text.tsx",
	"packages/web/src/screens/live-document.test.tsx",
	"packages/web/src/screens/live-editor-overlays.tsx",
	"packages/web/src/screens/live-editor.tsx",
	"packages/web/src/screens/provider-field-row.tsx",
	"packages/web/src/screens/text-entry-row.tsx",
	"packages/web/src/screens/tool-access.tsx",
	"packages/web/src/shell/AccountMenu.tsx",
	"packages/web/src/shell/Approvals.tsx",
	"packages/web/src/shell/Automations.tsx",
	"packages/web/src/shell/AvatarPicker.tsx",
	"packages/web/src/shell/BotsDirectory.tsx",
	"packages/web/src/shell/HelpMenu.tsx",
	"packages/web/src/shell/IconRail.tsx",
	"packages/web/src/shell/LoadFailure.tsx",
	"packages/web/src/shell/MobileHome.tsx",
	"packages/web/src/shell/MobileTabBar.tsx",
	"packages/web/src/shell/NewBot.tsx",
	"packages/web/src/shell/NewProject.tsx",
	"packages/web/src/shell/NotificationsPrompt.tsx",
	"packages/web/src/shell/OwnerNotFound.tsx",
	"packages/web/src/shell/OwnerSidebar.tsx",
	"packages/web/src/shell/OwnerWork.tsx",
	"packages/web/src/shell/PageFailure.tsx",
	"packages/web/src/shell/ProjectsDirectory.tsx",
	"packages/web/src/shell/SearchDialog.tsx",
	"packages/web/src/shell/Sidebar.tsx",
	"packages/web/src/shell/SidebarBot.tsx",
	"packages/web/src/shell/SidebarProject.tsx",
	"packages/web/src/shell/SlidingSidebar.tsx",
	"packages/web/src/shell/Stage.tsx",
	"packages/web/src/shell/You.tsx",
	"packages/web/src/ui/attention-dot.tsx",
	"packages/web/src/ui/close-button.tsx",
	"packages/web/src/ui/copy-icon-button.tsx",
	"packages/web/src/ui/dialog-form.tsx",
	"packages/web/src/ui/emoji-picker.tsx",
	"packages/web/src/ui/fold-section.tsx",
	"packages/web/src/ui/icon-button.tsx",
	"packages/web/src/ui/letter-tile.tsx",
	"packages/web/src/ui/more-menu.tsx",
	"packages/web/src/ui/name-dialog.tsx",
	"packages/web/src/ui/settings-page.tsx",
	"packages/web/src/ui/ui.test.tsx",
];
// The resolver leaves the web app's @/ alias unresolved, so match it alongside resolved paths.
const webUiPath = "(?:packages/web/src/ui|@/ui)";

/** @type {import("dependency-cruiser").IConfiguration} */
module.exports = {
	forbidden: [
		...packageRules,
		{
			name: "no-new-imports-of-components-to-replace",
			comment: `Use the shadcn replacement listed in ${replacementGuide}.`,
			severity: "error",
			from: {
				path: "^packages/web/src/(?:ui/([a-z0-9-]+)\\.tsx?$|)",
				pathNot: [
					"\\.stories\\.[cm]?[jt]sx?$",
					...filesStillUsingComponentsToReplace.map((file) => `^${file.replaceAll(".", "\\.")}$`),
				],
			},
			to: {
				path: `^${webUiPath}/(${componentsToReplace.join("|")})(?:\\.ts|\\.tsx)?$`,
				// $1 is the component name captured from the importing file's path.
				pathNot: `^${webUiPath}/$1(?:\\.ts|\\.tsx)?$`,
			},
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
		exclude: { path: "(^|/)(node_modules|dist|build|storybook-static)/" },
		combinedDependencies: true,
		enhancedResolveOptions: {
			exportsFields: ["exports"],
			conditionNames: ["import", "default", "types"],
			extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".d.ts"],
			mainFields: ["module", "main", "types"],
		},
	},
};
