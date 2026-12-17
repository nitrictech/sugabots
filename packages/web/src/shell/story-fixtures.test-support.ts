import type {
	Bot,
	BotColor,
	BotEyes,
	BotPermissions,
	BotShape,
	Project,
	ProjectPermissions,
} from "@sugabots/contracts";

/*
 * Projects and bots for the shell's stories, shaped like the design's example
 * workspace: Revenue, Engineering and Design, and the viewer's Personal
 * Assistant.
 */

const WORKSPACE = "0199a3a0-0000-7000-8000-000000000001";
const PERMISSIONS: ProjectPermissions = {
	rename: true,
	addMembersAndBots: true,
	enableBotConnectors: true,
	manageMembers: true,
	manageBots: true,
	leave: false,
	join: false,
	delete: true,
	resources: {
		readHistory: true,
		resolveChats: true,
		editFiles: true,
		openSettings: true,
		deleteFiles: true,
		manageConnectors: true,
		manageComputer: true,
		useDesktop: true,
		manageAutomations: true,
		pauseAutomations: true,
		runAutomations: true,
	},
};

/** What the viewer may do with a bot in the stories: everything. */
export const BOT_PERMISSIONS: BotPermissions = {
	update: true,
	delete: true,
	talk: true,
	manageMembers: false,
	resources: PERMISSIONS.resources,
};

/**
 * A project the viewer is in, so the workspace's list counts its members and
 * bots: the viewer alone, as the stories' members list answers, and
 * `botCount`, as many as `projectsWithBots` adds to it.
 */
function project(
	id: string,
	name: string,
	color: Project["color"],
	lead: Bot,
	botCount: number,
): Project {
	return {
		id: `0199a3a0-0000-7000-8000-0000000000${id}`,
		workspaceId: WORKSPACE,
		name,
		slug: name.toLowerCase(),
		color,
		description: null,
		leadBotId: lead.id,
		visibility: "public",
		isMember: true,
		permissions: PERMISSIONS,
		memberCount: 1,
		botCount,
		createdAt: "2026-09-01T00:00:00.000Z",
	};
}

let next = 0;
function bot(
	name: string,
	color: BotColor,
	eyes: BotEyes = "pill",
	shape: BotShape = "circle",
	extra: Partial<Bot> = {},
): Bot {
	next += 1;
	return {
		id: `0199a3a0-0000-7000-8000-0000000001${String(next).padStart(2, "0")}`,
		workspaceId: WORKSPACE,
		name,
		handle: name.toLowerCase().replace(/\s+/g, "-"),
		description: null,
		color,
		eyes,
		shape,
		model: "claude-sonnet-4-20250514",
		instructions: "",
		disabledTools: [],
		usesComputer: false,
		naturalBrowsing: false,
		createdBy: null,
		visibility: "public",
		assistant: false,
		pinned: true,
		defaultProjectId: `0199a3a0-0000-7000-8000-0000000002${String(next).padStart(2, "0")}`,
		permissions: BOT_PERMISSIONS,
		createdAt: "2026-09-01T00:00:00.000Z",
		...extra,
	};
}

export const growthDesk = bot("Growth Desk", "green");
export const accountManager = bot("Account Manager", "sky");
export const leadResearcher = bot("Lead Researcher", "ice");
export const linearHandler = bot("Linear Handler", "orange", "arc", "squircle");
export const oncall = bot("On-call", "rose", "dot", "hexagon");
/** The viewer's Personal Assistant. */
export const chief = bot("Chief", "purple", "wink", "blob", {
	assistant: true,
	visibility: "personal",
});
/** Another Personal Assistant the viewer made after Chief, which is not in `storyBots`. */
export const deputy = bot("Deputy", "teal", "pill", "squircle", {
	assistant: true,
	visibility: "personal",
	createdAt: "2026-10-01T00:00:00.000Z",
});
/** A personal bot the viewer made that is not a Personal Assistant, which is not in `storyBots`. */
export const tripPlanner = bot("Trip Planner", "amber", "dot", "star", { visibility: "personal" });

export const revenue = project("a1", "Revenue", "green", growthDesk, 3);
export const engineering = project("a2", "Engineering", "blue", linearHandler, 2);
export const design = project("a3", "Design", "plum", leadResearcher, 1);

/** The projects, each with the bots added to it. */
export const projectsWithBots = [
	{ project: revenue, bots: [growthDesk, accountManager, leadResearcher] },
	{ project: engineering, bots: [linearHandler, oncall] },
	{ project: design, bots: [leadResearcher] },
];

/** Every bot in the stories' workspace. */
export const storyBots: readonly Bot[] = [
	chief,
	growthDesk,
	accountManager,
	leadResearcher,
	linearHandler,
	oncall,
];
