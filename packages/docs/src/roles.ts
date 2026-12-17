import {
	WORKSPACE_ROLES,
	type WorkspaceRole,
	workspaceRoleDescription,
	workspaceRoleLabel,
} from "@sugabots/contracts";

interface RoleAbility {
	label: string;
	roles: readonly WorkspaceRole[];
	/** When the answer depends on something, like which bots you made or which projects you're in. */
	note?: string;
}

const EVERYONE = WORKSPACE_ROLES;
const ALL_BUT_VIEWERS: readonly WorkspaceRole[] = ["owner", "admin", "editor"];
const ADMINISTRATORS: readonly WorkspaceRole[] = ["owner", "admin"];

/** What each role may do, as the provers in packages/core/src/proofs/ allow it. */
export const roleAbilities: readonly RoleAbility[] = [
	{
		label: "Talk to bots and take part in their chats",
		roles: EVERYONE,
		note: "Shared bots, their own Personal bots and restricted bots they already have access to",
	},
	{
		label: "Join public projects and take part",
		roles: EVERYONE,
		note: "Join to read the project’s chats and files",
	},
	{
		label: "Make their own Personal Assistants",
		roles: EVERYONE,
	},
	{
		label: "Manage or delete their own Personal Assistants and start their automation runs",
		roles: EVERYONE,
		note: "Sugabots keeps each Personal Assistant's instructions and handle fixed",
	},
	{
		label: "Manage or delete their own other personal bots and start their automation runs",
		roles: ALL_BUT_VIEWERS,
	},
	{
		label: "Create Shared and Personal bots",
		roles: ALL_BUT_VIEWERS,
	},
	{
		label: "Change or delete Shared bots",
		roles: ALL_BUT_VIEWERS,
		note: "Only as a Manager of that bot",
	},
	{
		label: "Delete another member's personal bot or switch off its connectors and automations",
		roles: ADMINISTRATORS,
	},
	{
		label: "Answer approvals from automation runs",
		roles: EVERYONE,
		note: "The workspace's owner and admins, and the creator if they can manage the bot doing the run, can answer if they can open the run. The creator answers for their own personal bot. Requests to change a computer follow a separate rule",
	},
	{
		label: "Start automation runs in projects and for public or private bots",
		roles: ALL_BUT_VIEWERS,
		note: "Projects they belong to and public or private bots they can talk to. Paused automations can also be started by hand",
	},
	{
		label: "Answer a bot's approval in a chat",
		roles: EVERYONE,
		note: "For ordinary tool calls, the member whose message the bot is answering",
	},
	{
		label: "Answer a request to add an allowed host",
		roles: EVERYONE,
		note: "Project Managers for project computers. For a Shared or restricted bot’s original computer, the Owner, Admins and the creator if they have access. For a Personal bot, only its creator. Legacy Viewers can approve for their own Personal Assistants",
	},
	{
		label: "Create and edit documents and decks, including edits with a bot",
		roles: EVERYONE,
		note: "Viewers can do this in their own personal bots' projects. Elsewhere they can read the live files they reach",
	},
	{
		label: "Mark chats resolved and reopen them",
		roles: EVERYONE,
		note: "Viewers can do this in chats with their own Personal Assistants",
	},
	{
		label: "Click and type on a computer's desktop",
		roles: EVERYONE,
		note: "Viewers can click and type on their own Personal Assistants' desktops. They can watch other desktops they can reach",
	},
	{ label: "Create projects", roles: ALL_BUT_VIEWERS },
	{
		label: "Add members and bots to a project",
		roles: ALL_BUT_VIEWERS,
		note: "Managers in any project they manage. Contributors in Public projects they belong to",
	},
	{
		label: "Leave a project",
		roles: EVERYONE,
		note: "A Manager must remain",
	},
	{
		label:
			"Choose the default bot, change project settings and roles, remove members and bots, delete the project or its files, and manage connectors, computers and automations",
		roles: ALL_BUT_VIEWERS,
		note: "Only as a Manager of that project. Turning a bot's own connector on or off also requires workspace owner or admin access",
	},
	{ label: "See that personal bots exist, but not their chats", roles: ADMINISTRATORS },
	{ label: "Connect models and web search", roles: ADMINISTRATORS },
	{ label: "See what the workspace's models cost", roles: ADMINISTRATORS },
	{ label: "Rename the workspace and set its time zone", roles: ADMINISTRATORS },
	{
		label: "Invite members and manage existing Members and Viewers",
		roles: ADMINISTRATORS,
	},
	{ label: "Invite, appoint, demote and remove Admins", roles: ["owner"] },
	{
		label: "Hand over ownership",
		roles: ["owner"],
		note: "To an Admin or someone with the Member role",
	},
	{ label: "Delete the workspace", roles: ["owner"] },
];

/** The roles and what each may do, as Markdown, for readers who can't use the docs' interactive table. */
export function rolesMarkdown(): string {
	const summaries = WORKSPACE_ROLES.map(
		(role) => `- **${workspaceRoleLabel(role)}**: ${workspaceRoleDescription(role)}`,
	);
	const header = `| | ${WORKSPACE_ROLES.map(workspaceRoleLabel).join(" | ")} |`;
	const divider = `| --- |${WORKSPACE_ROLES.map(() => " --- |").join("")}`;
	const rows = roleAbilities.map((ability) => {
		const label = ability.note ? `${ability.label} (${ability.note})` : ability.label;
		const answers = WORKSPACE_ROLES.map((role) => (ability.roles.includes(role) ? "Yes" : "No"));
		return `| ${label} | ${answers.join(" | ")} |`;
	});
	return [summaries.join("\n"), [header, divider, ...rows].join("\n")].join("\n\n");
}
