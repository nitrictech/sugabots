import { SugabotsIcon } from "@sugabots/avatars";
import {
	BotIcon,
	BrainIcon,
	Building2Icon,
	ChartColumnIcon,
	ContainerIcon,
	GlobeIcon,
	HashIcon,
	MessageSquareIcon,
	RefreshCwIcon,
	ShieldCheckIcon,
	SlidersHorizontalIcon,
	SquareTerminalIcon,
	UsersIcon,
	WrenchIcon,
	ZapIcon,
} from "lucide-react";
import type { ComponentType } from "react";

/** A page's icon: a line icon, drawn as the app draws the same thing where it has one. */
export type DocIcon = ComponentType<{ className?: string; strokeWidth?: number }>;

/** A page's place in the docs: its file in `packages/docs/content/`, and its icon. */
interface DocLink {
	slug: string;
	icon: DocIcon;
}

/** One of the logo's four colours, which marks a group of pages, in the logo's order. */
export type DocAccent = "green" | "blue" | "red" | "orange";

export interface DocGroup {
	title: string;
	/** What the group covers, said on the docs home. */
	summary: string;
	accent: DocAccent;
	pages: readonly DocLink[];
}

/** The docs in reading order. A page in `packages/docs/content/` must be listed here to be published. */
export const docGroups: readonly DocGroup[] = [
	{
		title: "Start here",
		summary: "What Sugabots is, how to run it, and your first bot.",
		accent: "green",
		pages: [
			{ slug: "introduction", icon: SugabotsIcon },
			{ slug: "quickstart", icon: SquareTerminalIcon },
			{ slug: "first-workspace", icon: Building2Icon },
		],
	},
	{
		title: "How it works",
		summary: "The pieces of a workspace, and how members and bots use them together.",
		accent: "blue",
		pages: [
			{ slug: "bots", icon: BotIcon },
			{ slug: "projects", icon: HashIcon },
			{ slug: "chats", icon: MessageSquareIcon },
			{ slug: "tools-and-approvals", icon: ShieldCheckIcon },
			{ slug: "connectors", icon: WrenchIcon },
			{ slug: "models", icon: BrainIcon },
			{ slug: "usage", icon: ChartColumnIcon },
			{ slug: "web-search", icon: GlobeIcon },
			{ slug: "automations", icon: ZapIcon },
			{ slug: "members-and-roles", icon: UsersIcon },
		],
	},
	{
		title: "Run it yourself",
		summary: "Keep a server up to date, or host it for your team.",
		accent: "red",
		pages: [
			{ slug: "run-and-update", icon: RefreshCwIcon },
			{ slug: "deploy-with-docker", icon: ContainerIcon },
			{ slug: "upgrading-to-projects", icon: Building2Icon },
		],
	},
	{
		title: "Reference",
		summary: "Every setting, in one place.",
		accent: "orange",
		pages: [{ slug: "configuration", icon: SlidersHorizontalIcon }],
	},
];
