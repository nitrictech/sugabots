/**
 * The projects operations' contracts, each with its decisions in the exposure manifest.
 * `index.ts` spreads them, so adding an operation here touches no other file.
 */

import { Schema } from "effect";
import { botSchema } from "../bots.ts";
import { ClaimLost, ComputerMadeMeanwhile, ComputerUnavailable } from "../errors/computers.ts";
import {
	BotNotPublic,
	DirectChatAccessChanged,
	EmptyProjectUpdate,
	LastProjectManager,
	LeadsProjects,
	NotInProject,
	NotInWorkspace,
	PersonalBotInProject,
	ProjectGone,
	ProjectHasPrivateBots,
	ProjectLinkNotSent,
	ProjectManagerIneligible,
	ProjectSlugTaken,
	UnusableProjectName,
} from "../errors/projects.ts";
import {
	ActionForbidden,
	ApprovalNeeded,
	ApprovalRefused,
	BotCannotReach,
	ResourceHidden,
	TurnEnded,
} from "../errors/proofs.ts";
import { TurnExecutionSuperseded } from "../errors/turns.ts";
import { memberParticipantSchema } from "../messages.ts";
import {
	directChatAccessSchema,
	newProjectMemberSchema,
	newProjectSchema,
	projectMemberSchema,
	projectRoleSchema,
	projectSchema,
	projectUpdateSchema,
} from "../projects.ts";
import { uuidOrStringSchema, uuidSchema } from "../uuid.ts";
import { workspaceIdOrSlugSchema } from "../workspaces.ts";
import { OperationContract } from "./operation.ts";

/** How an operation that proves it reaches a project refuses. */
const reachRefusals = [ResourceHidden, BotCannotReach] as const;

/** How an operation that proves it reaches a project, and may act there, refuses. */
const refusals = [...reachRefusals, ActionForbidden] as const;

/** How an operation that proves what it may do in a workspace refuses. */
const workspaceRefusals = [ResourceHidden, ActionForbidden] as const;

/** How a bot's call that may wait for approval, and writes for its turn, is refused. */
const approvalAndFenceRefusals = [
	ApprovalNeeded,
	ApprovalRefused,
	TurnEnded,
	TurnExecutionSuperseded,
] as const;

const projectIdSchema = uuidSchema.annotate({ description: "The project's id." });

/** A project, by its id. */
const aProject = Schema.Struct({ projectId: projectIdSchema });

/** In direct chats, changing who has access always requires approval. */
const changesReachForMember = <const Tool extends string>(tool: Tool) =>
	({
		kind: "offered",
		tool,
		offeredIn: "memberBounds",
		approval: { kind: "always", approvers: "turn" },
		personalBotAsks: true,
	}) as const;

/** Held back: it changes who reaches the project, which a bot may only in member bounds. */
const changesWhoReaches = {
	kind: "heldBack",
	reason:
		"It changes who reaches the project, which a bot may do only in member bounds, and no tool does it yet.",
} as const;

export const projectsContracts = {
	"projects.list": OperationContract.make("projects.list", {
		description:
			"List the workspace's projects you are in, and the public ones you could join, by name.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema }),
		output: Schema.Array(projectSchema),
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/projects" },
		botLoop: {
			kind: "coveredBy",
			operation: "workspaces.guide",
			reason: "The workspace guide lists projects the member can find in regular use.",
		},
	}),
	"projects.directChatAccess": OperationContract.make("projects.directChatAccess", {
		description: "See what this bot may read or change in other projects from your direct chats.",
		input: aProject,
		output: Schema.Struct({ settings: directChatAccessSchema, botChanged: Schema.Boolean }),
		errors: refusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/projects/:projectId/direct-chat-access" },
		botLoop: { kind: "heldBack", reason: "Only the member can inspect their private settings." },
	}),
	"projects.setDirectChatAccess": OperationContract.make("projects.setDirectChatAccess", {
		description:
			"Choose what this bot may read or change for you across your direct chats in this workspace.",
		input: Schema.Struct({ projectId: projectIdSchema, settings: directChatAccessSchema }),
		output: Schema.Void,
		errors: [...refusals, DirectChatAccessChanged],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/projects/:projectId/direct-chat-access" },
		botLoop: { kind: "heldBack", reason: "A bot cannot give itself access to other projects." },
	}),
	"projects.setPinned": OperationContract.make("projects.setPinned", {
		description: "Pin or unpin a project in your sidebar. You must belong to the project.",
		input: Schema.Struct({ projectId: projectIdSchema, pinned: Schema.Boolean }),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/projects/:projectId/pin" },
		botLoop: {
			kind: "heldBack",
			reason: "Only the signed-in member arranges their project shortcuts.",
		},
	}),
	"projects.create": OperationContract.make("projects.create", {
		description:
			"Make a project with its creator as the first Manager. Optionally include a Shared bot as its default. Workspace members can find and join Public projects. Only members can find Private projects.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema.annotate({
				description: "The workspace's id or address.",
			}),
			...newProjectSchema.fields,
		}),
		output: projectSchema,
		errors: [
			...workspaceRefusals,
			UnusableProjectName,
			ProjectSlugTaken,
			BotNotPublic,
			PersonalBotInProject,
			...approvalAndFenceRefusals,
		],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspaces/:workspace/projects", status: 201 },
		botLoop: changesReachForMember("create_project"),
	}),
	"projects.update": OperationContract.make("projects.update", {
		description:
			"Change a project's name, address, color, description, visibility or default bot. Choose from bots already in the project. Remove existing restricted bots before making a project Public.",
		input: Schema.Struct({ projectId: uuidSchema, changes: projectUpdateSchema }),
		output: projectSchema,
		errors: [...refusals, EmptyProjectUpdate, ProjectGone, ProjectSlugTaken, ProjectHasPrivateBots],
		changes: true,
		http: { kind: "offered", method: "PATCH", path: "/projects/:projectId" },
		botLoop: {
			kind: "heldBack",
			reason: "Project Managers choose the default bot and visibility in project settings.",
		},
	}),
	"projects.remove": OperationContract.make("projects.remove", {
		description:
			"Delete a project, its chats, files and versions, automations and run history, connectors and computer. A recorded deletion resumes when the computer provider is reachable.",
		input: aProject,
		output: Schema.Void,
		errors: [...refusals, ComputerUnavailable, ComputerMadeMeanwhile, ClaimLost],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/projects/:projectId" },
		botLoop: {
			kind: "heldBack",
			reason: "A signed-in project Manager must confirm deletion.",
		},
	}),
	"projects.listMembers": OperationContract.make("projects.listMembers", {
		description: "List the members in a project, by name.",
		input: aProject,
		output: Schema.Array(projectMemberSchema),
		errors: reachRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/projects/:projectId/members" },
		botLoop: {
			kind: "heldBack",
			reason:
				"No tool lists a project's members; offering one waits for tools to become operations.",
		},
	}),
	"projects.listMembersReaching": OperationContract.make("projects.listMembersReaching", {
		description:
			"List the members who reach a project, by name: its members, or in a bot's own project, whoever can talk to the bot.",
		input: aProject,
		output: Schema.Array(memberParticipantSchema),
		errors: reachRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/projects/:projectId/members-reaching" },
		botLoop: {
			kind: "heldBack",
			reason:
				"It is who the web app's composer suggests for a mention before a chat has details; a bot mentions those it sees in the chat.",
		},
	}),
	"projects.addMember": OperationContract.make("projects.addMember", {
		description: "Add a workspace member as a Contributor. Existing roles stay the same.",
		input: Schema.Struct({ projectId: uuidSchema, ...newProjectMemberSchema.fields }),
		output: Schema.Void,
		errors: [...refusals, NotInWorkspace],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/members" },
		botLoop: changesWhoReaches,
	}),
	"projects.requestAccess": OperationContract.make("projects.requestAccess", {
		description: "Ask a Manager to add a workspace member or Shared bot to this project.",
		input: Schema.Struct({
			projectId: uuidSchema,
			target: Schema.Struct({ kind: Schema.Literals(["member", "bot"]), id: uuidSchema }),
		}),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/access-requests" },
		botLoop: { kind: "heldBack", reason: "A project member chooses who to request access for." },
	}),
	"projects.decideAccessRequest": OperationContract.make("projects.decideAccessRequest", {
		description: "Approve or deny adding the member or Shared bot a project member requested.",
		input: Schema.Struct({
			projectId: uuidSchema,
			requestId: uuidSchema,
			decision: Schema.Literals(["approve", "deny"]),
		}),
		output: Schema.Void,
		errors: [...refusals, NotInWorkspace, BotNotPublic, PersonalBotInProject],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/projects/:projectId/access-requests/:requestId",
		},
		botLoop: { kind: "heldBack", reason: "Only a signed-in project Manager can decide." },
	}),
	"projects.sendListing": OperationContract.make("projects.sendListing", {
		description: "Email only the project listing link to a member who can already find it.",
		input: Schema.Struct({ projectId: uuidSchema, memberId: uuidSchema }),
		output: Schema.Void,
		errors: [...refusals, ProjectLinkNotSent],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/listing" },
		botLoop: { kind: "heldBack", reason: "Only a project member can choose to send a link." },
	}),
	"projects.changeRole": OperationContract.make("projects.changeRole", {
		description:
			"Change a project member's role. Only a Manager can do this. At least one Manager must remain.",
		input: Schema.Struct({ projectId: uuidSchema, memberId: uuidSchema, role: projectRoleSchema }),
		output: Schema.Void,
		errors: [...refusals, LastProjectManager, ProjectManagerIneligible, NotInProject],
		changes: true,
		http: { kind: "offered", method: "PATCH", path: "/projects/:projectId/members/:memberId" },
		botLoop: changesWhoReaches,
	}),
	"projects.removeMember": OperationContract.make("projects.removeMember", {
		description: "Remove a project member. At least one Manager must remain.",
		input: Schema.Struct({ projectId: uuidSchema, memberId: uuidOrStringSchema }),
		output: Schema.Void,
		errors: [...refusals, LastProjectManager, NotInProject],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/projects/:projectId/members/:memberId" },
		botLoop: changesWhoReaches,
	}),
	"projects.leave": OperationContract.make("projects.leave", {
		description: "Leave a project. At least one Manager must remain.",
		input: aProject,
		output: Schema.Void,
		errors: [...refusals, LastProjectManager, NotInProject],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/projects/:projectId/membership" },
		botLoop: changesWhoReaches,
	}),
	"projects.join": OperationContract.make("projects.join", {
		description: "Join a public project as a Contributor. Existing roles stay the same.",
		input: aProject,
		output: projectSchema,
		errors: [...workspaceRefusals, ...approvalAndFenceRefusals],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/projects/:projectId/membership" },
		botLoop: changesReachForMember("join_project"),
	}),
	"projects.listBots": OperationContract.make("projects.listBots", {
		description: "List a project's bots, by name.",
		input: aProject,
		output: Schema.Array(botSchema),
		errors: reachRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/projects/:projectId/bots" },
		botLoop: {
			kind: "heldBack",
			reason: "No tool lists a project's bots; offering one waits for tools to become operations.",
		},
	}),
	"projects.addBot": OperationContract.make("projects.addBot", {
		description: "Add a Shared bot to a project so project members can mention it.",
		input: Schema.Struct({
			projectId: projectIdSchema,
			botId: uuidSchema.annotate({ description: "The bot's id." }),
		}),
		output: Schema.Void,
		errors: [...refusals, BotNotPublic, PersonalBotInProject, ...approvalAndFenceRefusals],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/bots" },
		botLoop: changesReachForMember("add_bot_to_project"),
	}),
	"projects.removeBot": OperationContract.make("projects.removeBot", {
		description:
			"Take a bot out of a project. When removing the default, choose another first if other bots remain.",
		input: Schema.Struct({ projectId: uuidSchema, botId: uuidSchema }),
		output: Schema.Void,
		errors: [...refusals, LeadsProjects],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/projects/:projectId/bots/:botId" },
		botLoop: changesWhoReaches,
	}),
} as const;
