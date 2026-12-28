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
		note: "Published Shared bots, their own drafts and Personal bots, and restricted bots they already have access to",
	},
	{
		label: "Join public projects and take part",
		roles: EVERYONE,
		note: "Join to read the project’s chats and files",
	},
	{
		label: "Create personal bots",
		roles: EVERYONE,
		note: "Each acts with its creator's own permissions",
	},
	{
		label: "Manage or delete their own personal bots and start or stop their automation runs",
		roles: EVERYONE,
	},
	{
		label: "Create Shared bots and publish their own drafts",
		roles: ALL_BUT_VIEWERS,
	},
	{
		label: "Change or delete published Shared bots",
		roles: ALL_BUT_VIEWERS,
		note: "Only as a Manager of that bot",
	},
	{
		label: "Delete another member's unpublished Shared bot",
		roles: ADMINISTRATORS,
		note: "Even after the creator leaves. The draft instructions and setup chat stay private",
	},
	{
		label: "Delete another member's Personal bot or switch off its connectors and automations",
		roles: ADMINISTRATORS,
	},
	{
		label: "Answer approvals from automation runs",
		roles: EVERYONE,
		note: "For a project run, members need access to its chat and permission for the action. Only the owner of direct work can approve its calls",
	},
	{
		label: "Start or stop one run or interrupt a bot's reply in a project",
		roles: ALL_BUT_VIEWERS,
		note: "In projects they belong to. This leaves the schedule unchanged",
	},
	{
		label: "Create, edit, pause, resume or delete project automations",
		roles: ALL_BUT_VIEWERS,
		note: "As a Manager or Contributor in that project",
	},
	{
		label: "Answer a bot's approval in a chat",
		roles: EVERYONE,
		note: "For ordinary tool calls, the member whose message the bot is answering",
	},
	{
		label: "Answer a request to add an allowed host",
		roles: EVERYONE,
		note: "Project Managers for project computers and the member who manages the computer for direct work",
	},
	{
		label: "Create, edit and delete files",
		roles: EVERYONE,
		note: "Managers and Contributors can delete files even when there's no editor for the format. Viewers can change files only in direct chats with their own Personal bots",
	},
	{
		label: "Mark chats resolved and reopen them",
		roles: EVERYONE,
		note: "Any project member can do this for everyone. Viewers can also do this in direct chats with their own Personal bots",
	},
	{
		label: "Watch and control a computer's desktop",
		roles: EVERYONE,
		note: "Managers and Contributors in projects, or the member in direct chats. Viewers can only do this in direct chats with their own Personal bots",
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
			"Choose the default bot, change project settings and roles, remove members and bots, delete the project or a shared chat, and manage connectors and computers",
		roles: ALL_BUT_VIEWERS,
		note: "Only as a Manager of that project. Turning a bot's own connector on or off also requires workspace owner or admin access",
	},
	{ label: "See that personal bots exist, but not their chats", roles: ADMINISTRATORS },
	{ label: "Connect models and web search", roles: ADMINISTRATORS },
	{ label: "See what the workspace's models cost", roles: ADMINISTRATORS },
	{ label: "Rename the workspace", roles: ADMINISTRATORS },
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
