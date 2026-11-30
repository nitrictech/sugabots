/** A page's place in the docs: its file in `packages/docs/content/`. */
interface DocLink {
	slug: string;
}

export interface DocGroup {
	title: string;
	/** What the group covers, said on the docs home. */
	summary: string;
	pages: readonly DocLink[];
}

/** The docs in reading order. A page in `packages/docs/content/` must be listed here to be published. */
export const docGroups: readonly DocGroup[] = [
	{
		title: "Start here",
		summary: "What Sugabots is, how to run it, and your first bot.",
		pages: [{ slug: "introduction" }, { slug: "quickstart" }, { slug: "first-workspace" }],
	},
	{
		title: "How it works",
		summary: "The pieces of a workspace, and how members and bots use them together.",
		pages: [
			{ slug: "bots" },
			{ slug: "projects" },
			{ slug: "chats" },
			{ slug: "tools-and-approvals" },
			{ slug: "connectors" },
			{ slug: "models" },
			{ slug: "usage" },
			{ slug: "web-search" },
			{ slug: "automations" },
			{ slug: "members-and-roles" },
		],
	},
	{
		title: "Run it yourself",
		summary: "Keep a server up to date, or host it for your team.",
		pages: [
			{ slug: "run-and-update" },
			{ slug: "deploy-with-docker" },
			{ slug: "upgrading-to-projects" },
		],
	},
	{
		title: "Reference",
		summary: "Every setting, in one place.",
		pages: [{ slug: "configuration" }],
	},
];
