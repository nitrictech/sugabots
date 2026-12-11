/** A page's place in the docs: its file in `packages/docs/content/`. */
interface DocLink {
	slug: string;
}

export interface DocGroup {
	title: string;
	pages: readonly DocLink[];
}

/** The page the docs open on, at the top of their list: `/docs` sends readers here. */
export const firstDocPage: DocLink = { slug: "quickstart" };

/** The docs in reading order. A page in `packages/docs/content/` must be listed here to be published. */
export const docGroups: readonly DocGroup[] = [
	{
		title: "Start here",
		pages: [firstDocPage, { slug: "introduction" }, { slug: "first-workspace" }],
	},
	{
		title: "How it works",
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
		pages: [
			{ slug: "run-and-update" },
			{ slug: "deploy-with-docker" },
			{ slug: "upgrading-to-projects" },
		],
	},
	{
		title: "Reference",
		pages: [{ slug: "configuration" }],
	},
];
