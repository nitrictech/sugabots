/**
 * The bots operations' contracts, each with its decisions in the exposure manifest.
 * `index.ts` spreads them, so adding an operation here touches no other file.
 */

import { Schema } from "effect";
import {
	botManagerSchema,
	botSchema,
	botUpdateSchema,
	DESCRIPTION_MAX_LENGTH,
	INSTRUCTIONS_MAX_LENGTH,
	newBotSchema,
	systemBotKeySchema,
} from "../bots.ts";
import {
	AssistantHandleFixed,
	AssistantInstructionsManaged,
	BotGone,
	BotHandleReserved,
	BotManagerIneligible,
	BotNameTaken,
	EmptyBotUpdate,
	LastBotManager,
	SystemBotImmutable,
	SystemBotMissing,
} from "../errors/bots.ts";
import { NotInWorkspace } from "../errors/projects.ts";
import {
	ActionForbidden,
	ApprovalNeeded,
	ApprovalRefused,
	ResourceHidden,
	TurnEnded,
} from "../errors/proofs.ts";
import { ModelNotEnabled } from "../errors/providers.ts";
import { TurnExecutionSuperseded } from "../errors/turns.ts";
import { systemBotSchema, systemBotUpdateSchema } from "../system-bots.ts";
import { uuidSchema } from "../uuid.ts";
import { workspaceIdOrSlugSchema } from "../workspaces.ts";
import { signedInMemberOnly } from "./exposure.ts";
import { OperationContract } from "./operation.ts";

/** How an operation that proves what it may do in a workspace, or to a bot, refuses. */
const refusals = [ResourceHidden, ActionForbidden] as const;

/** How a bot's call that may wait for approval, and writes for its turn, is refused. */
const approvalAndFenceRefusals = [
	ApprovalNeeded,
	ApprovalRefused,
	TurnEnded,
	TurnExecutionSuperseded,
] as const;

/** A bot, by its id. */
const aBot = Schema.Struct({ botId: uuidSchema.annotate({ description: "The bot's id." }) });

/** In direct chats, ask before changing the member's sidebar. */
const forMemberInMemberBounds = <const Tool extends string>(tool: Tool) =>
	({
		kind: "offered",
		tool,
		offeredIn: "memberBounds",
		approval: { kind: "always", approvers: "turn" },
		personalBotAsks: true,
	}) as const;

const manageManagers = {
	kind: "heldBack",
	reason: "Only signed-in members can appoint or remove Shared bot Managers.",
} as const;

export const botsContracts = {
	"bots.list": OperationContract.make("bots.list", {
		description: "List the bots you can use and deleted bots whose history you can still read.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema }),
		output: Schema.Array(botSchema),
		errors: refusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/bots" },
		botLoop: {
			kind: "coveredBy",
			operation: "workspaces.guide",
			reason: "The workspace guide lists bots the member can find in regular use.",
		},
	}),
	"bots.listForRestriction": OperationContract.make("bots.listForRestriction", {
		description:
			"List other members' Personal bots in Workspace Settings to restrict or delete them.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema }),
		output: Schema.Array(botSchema),
		errors: refusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/personal-bots" },
		botLoop: signedInMemberOnly,
	}),
	"bots.open": OperationContract.make("bots.open", {
		description:
			"Open your private chats and resources with this bot, creating your personal project on first use.",
		input: aBot,
		output: Schema.Struct({ projectId: uuidSchema }),
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/bots/:botId/personal-project" },
		botLoop: {
			kind: "heldBack",
			reason: "Only a signed-in member can open their own direct chats.",
		},
	}),
	"bots.create": OperationContract.make("bots.create", {
		description:
			"Create a Personal bot or a private draft of a Shared bot. Choose a model before starting the setup chat.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema, ...newBotSchema.fields }),
		output: botSchema,
		errors: [...refusals, ModelNotEnabled, BotNameTaken, BotHandleReserved],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspaces/:workspace/bots", status: 201 },
		botLoop: {
			kind: "heldBack",
			reason: "Bots have no tool for creating another bot.",
		},
	}),
	"bots.update": OperationContract.make("bots.update", {
		description:
			"Change a bot you manage. For a Shared draft, set draftAction to save to keep changes private. Only the creator can use approveAndPublish with the reviewed instructions and description to share the bot with the workspace.",
		input: Schema.Struct({ botId: uuidSchema, changes: botUpdateSchema }),
		output: botSchema,
		errors: [
			...refusals,
			EmptyBotUpdate,
			ModelNotEnabled,
			BotNameTaken,
			BotHandleReserved,
			BotGone,
			SystemBotImmutable,
			AssistantInstructionsManaged,
			AssistantHandleFixed,
		],
		changes: true,
		http: { kind: "offered", method: "PATCH", path: "/bots/:botId" },
		botLoop: {
			kind: "heldBack",
			reason:
				"Only a signed-in member can edit settings. Bots propose instruction changes through bots.saveInstructions for approval.",
		},
	}),
	"bots.saveInstructions": OperationContract.make("bots.saveInstructions", {
		description:
			"Suggest replacement instructions and a description. Send the full text for review. The creator approves for a Personal bot or a Shared bot draft. Approving a draft publishes both to the workspace. Only a current bot Manager can approve later changes to a Shared bot. Leave out private details. Call it when setting yourself up, when someone asks you to change how you work, or when their reply shows you set yourself up for the wrong kind of work: then set yourself up again for the work they meant, and do that work yourself. Not for remembering things about a member. The member approves it before it is saved. Returns your settings page, where members read and change them.",
		input: Schema.Struct({
			instructions: Schema.String.check(
				Schema.isMinLength(1),
				Schema.isMaxLength(INSTRUCTIONS_MAX_LENGTH),
			).annotate({ description: "Your instructions in Markdown, addressed to yourself." }),
			description: Schema.String.check(
				Schema.isMinLength(1),
				Schema.isMaxLength(DESCRIPTION_MAX_LENGTH),
			).annotate({
				description:
					"One or two sentences telling the other bots in the workspace what to come to you for.",
			}),
		}),
		output: Schema.Struct({
			saved: Schema.Literal(true),
			/** The bot's settings page, where members read and change what was saved. */
			settingsUrl: Schema.String,
		}),
		errors: [...refusals, BotGone, AssistantInstructionsManaged, ...approvalAndFenceRefusals],
		changes: true,
		http: {
			kind: "heldBack",
			reason:
				"A bot saves its own instructions in a turn; members change a bot through bots.update.",
		},
		botLoop: {
			kind: "offered",
			tool: "save_instructions",
			offeredIn: "ownChats",
			approval: { kind: "always", approvers: "turn" },
			personalBotAsks: true,
		},
	}),
	"bots.remove": OperationContract.make("bots.remove", {
		description:
			"Stop a bot and its outstanding work. Keep its replies and each member’s private chats, files and settings. If a project loses its default bot, its Managers choose the replacement.",
		input: aBot,
		output: Schema.Void,
		errors: [...refusals, SystemBotImmutable],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/bots/:botId" },
		botLoop: {
			kind: "heldBack",
			reason: "Members confirm deletion in the web app.",
		},
	}),
	"bots.listManagers": OperationContract.make("bots.listManagers", {
		description: "List the Managers of a Shared bot you manage.",
		input: aBot,
		output: Schema.Array(botManagerSchema),
		errors: refusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/bots/:botId/managers" },
		botLoop: manageManagers,
	}),
	"bots.addManager": OperationContract.make("bots.addManager", {
		description: "Appoint a workspace member as a Manager of a Shared bot.",
		input: Schema.Struct({ botId: uuidSchema, memberId: uuidSchema }),
		output: Schema.Void,
		errors: [...refusals, NotInWorkspace, BotManagerIneligible],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/bots/:botId/managers" },
		botLoop: manageManagers,
	}),
	"bots.removeManager": OperationContract.make("bots.removeManager", {
		description: "Remove a Shared bot Manager while keeping at least one.",
		input: Schema.Struct({ botId: uuidSchema, memberId: uuidSchema }),
		output: Schema.Void,
		errors: [...refusals, LastBotManager],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/bots/:botId/managers/:memberId" },
		botLoop: manageManagers,
	}),
	"bots.pin": OperationContract.make("bots.pin", {
		description:
			"Pin a bot you can talk to in your sidebar, or for a bot, in the sidebar of the member it acts for.",
		input: aBot,
		output: botSchema,
		errors: [...refusals, ...approvalAndFenceRefusals],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/bots/:botId/pin" },
		botLoop: forMemberInMemberBounds("pin_bot"),
	}),
	"bots.unpin": OperationContract.make("bots.unpin", {
		description:
			"Take a bot off your sidebar, or for a bot, off the sidebar of the member it acts for.",
		input: aBot,
		output: botSchema,
		errors: [...refusals, ...approvalAndFenceRefusals],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/bots/:botId/pin" },
		botLoop: forMemberInMemberBounds("unpin_bot"),
	}),
	"systemBots.list": OperationContract.make("systemBots.list", {
		description:
			"List the workspace's system bots, such as Compaction, with the model each runs on.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema }),
		output: Schema.Array(systemBotSchema),
		errors: refusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/system-bots" },
		botLoop: signedInMemberOnly,
	}),
	"systemBots.update": OperationContract.make("systemBots.update", {
		description: "Choose the model, one the workspace offers, that one of its system bots runs on.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			key: systemBotKeySchema,
			...systemBotUpdateSchema.fields,
		}),
		output: systemBotSchema,
		errors: [...refusals, ModelNotEnabled, SystemBotMissing],
		changes: true,
		http: { kind: "offered", method: "PATCH", path: "/workspaces/:workspace/system-bots/:key" },
		botLoop: signedInMemberOnly,
	}),
} as const;
