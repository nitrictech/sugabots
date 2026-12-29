/**
 * The computers operations' contracts, each with its decisions in the exposure manifest.
 * `index.ts` spreads them, so adding an operation here touches no other file.
 */

import { UserText } from "@sugabots/errors";
import { Effect, Schema } from "effect";
import { attachmentNameSchema, MAX_ATTACHMENTS_PER_MESSAGE } from "../attachments.ts";
import {
	computerAccessSchema,
	computerConfirmationSchema,
	computerHostSchema,
	computerNetworkSettingsSchema,
	computerProviderSchema,
	computerProviderUpdateSchema,
	computerTemplateSchema,
	HOST_REQUEST_TOOL,
	newComputerHostSchema,
	newComputerProviderSchema,
	projectComputerDiskSchema,
	projectComputerNetworkSchema,
	projectComputerSchema,
} from "../computer-providers.ts";
import {
	ClaimLost,
	ComputerHostBlocked,
	ComputerInUse,
	ComputerMadeMeanwhile,
	ComputerProviderBuiltInFixed,
	ComputerProviderHasComputers,
	ComputerProviderIncomplete,
	ComputerProviderNotFound,
	ComputersNotDestroyed,
	ComputerUnavailable,
	DesktopUnavailable,
	NoComputer,
	NoComputerProvider,
	NoTemplates,
	UpgradeFailed,
} from "../errors/computers.ts";
import {
	ActionForbidden,
	ApprovalNeeded,
	ApprovalRefused,
	BotCannotReach,
	ResourceHidden,
	TurnEnded,
} from "../errors/proofs.ts";
import { UrlNotAllowed } from "../errors/providers.ts";
import { TurnExecutionSuperseded } from "../errors/turns.ts";
import { providerTestResultSchema } from "../model-providers.ts";
import { uuidOrStringSchema, uuidSchema } from "../uuid.ts";
import { workspaceIdOrSlugSchema } from "../workspaces.ts";
import { signedInMemberOnly } from "./exposure.ts";
import { OperationContract } from "./operation.ts";

/** How an operation that proves it reaches a project refuses. */
const reachRefusals = [ResourceHidden, BotCannotReach] as const;

/** How an operation that proves it reaches a project, and may act there, refuses. */
const refusals = [...reachRefusals, ActionForbidden] as const;

/** How an operation that proves what it may do in a workspace refuses. */
const workspaceRefusals = [ResourceHidden, ActionForbidden] as const;

/** A workspace, by its id or its slug. */
const aWorkspace = Schema.Struct({ workspace: workspaceIdOrSlugSchema });

/** One of a workspace's computer providers. */
const aProvider = Schema.Struct({ workspace: workspaceIdOrSlugSchema, providerId: uuidSchema });

/** A host in a workspace's lists. */
const aWorkspaceHost = Schema.Struct({
	workspace: workspaceIdOrSlugSchema,
	...newComputerHostSchema.fields,
});

/** A project, by its id. */
const aProject = Schema.Struct({ projectId: uuidSchema });

const upgradeRefusals = [
	...refusals,
	NoComputerProvider,
	ClaimLost,
	ComputerInUse,
	NoComputer,
	UpgradeFailed,
	ComputerUnavailable,
] as const;

/** A host in a project's list. */
const aProjectHost = Schema.Struct({ projectId: uuidSchema, host: computerHostSchema });

/**
 * A bot's desktop in a chat, open for its viewer: where the entrypoint
 * reaches the desktop's VNC server, and the password it signs in with for
 * the member, who never sees either; and whether they may take it over.
 */
const openDesktopSchema = Schema.Struct({
	endpoint: Schema.Struct({
		url: Schema.String,
		headers: Schema.Record(Schema.String, Schema.String),
	}),
	password: Schema.String,
	control: Schema.Boolean,
});

/**
 * The largest file a bot can share. It is read as the bots' user, through a
 * command that prints it as base64, which holds the whole file in the
 * server's memory on the way out.
 */
export const MAX_SHARED_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SHARED_FILE_MEGABYTES = MAX_SHARED_FILE_BYTES / (1024 * 1024);

const DEFAULT_COMMAND_TIMEOUT_SECONDS = 120;
const MAX_COMMAND_TIMEOUT_SECONDS = 900;
const MAX_WRITTEN_CHARACTERS = 1_000_000;

/**
 * How a bot's use of its computer refuses: the chat's project out of reach,
 * a bot whose computer use is off or whose asker may change nothing there, a
 * workspace with no computer provider, a call still waiting for approval, and
 * a turn that has ended or been taken over.
 */
const computerUseRefusals = [
	ResourceHidden,
	BotCannotReach,
	ActionForbidden,
	NoComputerProvider,
	ApprovalNeeded,
	ApprovalRefused,
	TurnEnded,
	TurnExecutionSuperseded,
] as const;

/** What the bot is told when the computer couldn't do the work, as a result rather than a refusal. */
const computerFailedSchema = Schema.Struct({
	status: Schema.Literal("failed"),
	error: UserText.schema,
});

/** What the bot is told of how its computer came back, on the first call that finds out. */
const arrivalNote = { note: Schema.optional(UserText.schema) };

const computerPathSchema = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(4_096),
).annotate({
	description: "A path on your computer, relative to this chat's folder unless it starts with /",
});

/** An image a result carries for the model to look at, base64. */
const shownImageSchema = Schema.Struct({ data: Schema.String, mediaType: Schema.String });

/** Held back: it changes allowed hosts, which a bot may only in member bounds, and no tool does it yet. */
const changesAllowedHosts = {
	kind: "heldBack",
	reason:
		"It changes a project's allowed hosts, which a bot may do only in member bounds, and no tool does it yet. A bot asks for a host with its request_host tool, which its project's managers decide.",
} as const;

/** Held back: the note its computer tools write on each turn tells a bot this already. */
const toldEachTurn = <const What extends string>(what: What) =>
	({
		kind: "heldBack",
		reason: `A bot is told ${what} in the note on each turn that its computer tools write.`,
	}) as const;

/** Held back: a member reaches a computer through the desktop viewer, not through a bot's tools. */
const heldForBots = <const What extends string>(what: What) =>
	({
		kind: "heldBack",
		reason: `Only a bot works on a computer through ${what}; a member watches or takes over its desktop with computers.viewDesktop.`,
	}) as const;

/**
 * Offered as `tool` in every turn, which works on its chat's project's
 * computer when it may. Each tool declares when it needs the turn’s approvers,
 * and whether a personal bot asks its creator first.
 */
const worksOnComputer = <const Tool extends string, const Policy extends "never" | "outsideRuns">(
	tool: Tool,
	policy: Policy,
	{ personalBotAsks }: { readonly personalBotAsks: boolean },
) =>
	({
		kind: "offered",
		tool,
		offeredIn: "everywhere",
		approval: { kind: policy },
		personalBotAsks,
	}) as const;

export const computersContracts = {
	"computers.viewDesktop": OperationContract.makeLongRunning("computers.viewDesktop", {
		description:
			"Watch and control a bot's desktop in this chat while the member has desktop access.",
		input: Schema.Struct({ chatId: uuidOrStringSchema, botId: uuidOrStringSchema }),
		output: openDesktopSchema,
		errors: [ResourceHidden, ActionForbidden, DesktopUnavailable, ComputerUnavailable],
		http: {
			kind: "heldBack",
			reason: "The desktop viewer's WebSocket opens it, and relays the desktop to the member.",
		},
		botLoop: {
			kind: "heldBack",
			reason: "A bot works on its computer through its computer tools, not a viewer.",
		},
	}),
	"computerProviders.list": OperationContract.make("computerProviders.list", {
		description: "List the computer providers the workspace has set up, with their settings.",
		input: aWorkspace,
		output: Schema.Array(computerProviderSchema),
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/computer-providers" },
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.access": OperationContract.make("computerProviders.access", {
		description:
			"Say whether the workspace's projects and bots can be given a computer: whether it has a computer provider enabled.",
		input: aWorkspace,
		output: computerAccessSchema,
		errors: workspaceRefusals,
		changes: false,
		http: {
			kind: "offered",
			method: "GET",
			path: "/workspaces/:workspace/computer-providers/access",
		},
		botLoop: toldEachTurn("when it has no computer"),
	}),
	"computerProviders.create": OperationContract.make("computerProviders.create", {
		description:
			"Set up a computer provider for the workspace. Enabling it disables whichever was enabled before.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			...newComputerProviderSchema.fields,
		}),
		output: computerProviderSchema,
		errors: [...workspaceRefusals, UrlNotAllowed, ComputerProviderIncomplete],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/computer-providers",
			status: 201,
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.update": OperationContract.make("computerProviders.update", {
		description:
			"Change a computer provider's settings or key, or enable it, which disables whichever was enabled before.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			providerId: uuidSchema,
			changes: computerProviderUpdateSchema,
		}),
		output: computerProviderSchema,
		errors: [
			...workspaceRefusals,
			ComputerProviderNotFound,
			UrlNotAllowed,
			ComputerProviderIncomplete,
			ComputerProviderBuiltInFixed,
			ComputerProviderHasComputers,
		],
		changes: true,
		http: {
			kind: "offered",
			method: "PATCH",
			path: "/workspaces/:workspace/computer-providers/:providerId",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.remove": OperationContract.make("computerProviders.remove", {
		description:
			"Remove a computer provider, destroying the computers it made first. It is kept when they can't be destroyed.",
		input: aProvider,
		output: Schema.Void,
		errors: [
			...workspaceRefusals,
			ComputerProviderNotFound,
			ComputersNotDestroyed,
			ComputerMadeMeanwhile,
		],
		changes: true,
		http: {
			kind: "offered",
			method: "DELETE",
			path: "/workspaces/:workspace/computer-providers/:providerId",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.template": OperationContract.make("computerProviders.template", {
		description:
			"Say how a computer provider's template stands, for a provider that builds its computers from one.",
		input: aProvider,
		output: computerTemplateSchema,
		errors: [...workspaceRefusals, ComputerProviderNotFound, ComputerUnavailable],
		changes: false,
		http: {
			kind: "offered",
			method: "GET",
			path: "/workspaces/:workspace/computer-providers/:providerId/template",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.prepareTemplate": OperationContract.make("computerProviders.prepareTemplate", {
		description:
			"Start building a computer provider's template from its image, in the workspace's own account.",
		input: aProvider,
		output: computerTemplateSchema,
		errors: [...workspaceRefusals, ComputerProviderNotFound, NoTemplates, ComputerUnavailable],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/computer-providers/:providerId/template",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.test": OperationContract.make("computerProviders.test", {
		description:
			"Ask a computer provider whether it answers and accepts its key, and record how that went.",
		input: aProvider,
		output: providerTestResultSchema,
		errors: [...workspaceRefusals, ComputerProviderNotFound],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/computer-providers/:providerId/test",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.disks": OperationContract.make("computerProviders.disks", {
		description:
			"Say how full the disks of the computers of the projects you reach are, of those measured.",
		input: aWorkspace,
		output: Schema.Array(projectComputerDiskSchema),
		errors: [ResourceHidden],
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/computer-disks" },
		botLoop: toldEachTurn("when its computer's disk is nearly full"),
	}),
	"computerProviders.network": OperationContract.make("computerProviders.network", {
		description:
			"Show which hosts every computer of the workspace may reach, and which none may: trusted, allowed and blocked hosts.",
		input: aWorkspace,
		output: computerNetworkSettingsSchema,
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/computer-network" },
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.addHost": OperationContract.make("computerProviders.addHost", {
		description: "Let every computer of the workspace reach a host.",
		input: aWorkspaceHost,
		output: computerNetworkSettingsSchema,
		errors: workspaceRefusals,
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/computer-network/hosts",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.removeHost": OperationContract.make("computerProviders.removeHost", {
		description: "Take a host off the hosts every computer of the workspace may reach.",
		input: aWorkspaceHost,
		output: computerNetworkSettingsSchema,
		errors: workspaceRefusals,
		changes: true,
		http: {
			kind: "offered",
			method: "DELETE",
			path: "/workspaces/:workspace/computer-network/hosts/:host",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.blockHost": OperationContract.make("computerProviders.blockHost", {
		description: "Keep every computer of the workspace from reaching a host, whatever allows it.",
		input: aWorkspaceHost,
		output: computerNetworkSettingsSchema,
		errors: workspaceRefusals,
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/computer-network/blocked-hosts",
		},
		botLoop: signedInMemberOnly,
	}),
	"computerProviders.unblockHost": OperationContract.make("computerProviders.unblockHost", {
		description: "Take a host off the workspace's blocked hosts.",
		input: aWorkspaceHost,
		output: computerNetworkSettingsSchema,
		errors: workspaceRefusals,
		changes: true,
		http: {
			kind: "offered",
			method: "DELETE",
			path: "/workspaces/:workspace/computer-network/blocked-hosts/:host",
		},
		botLoop: signedInMemberOnly,
	}),
	"projectComputer.get": OperationContract.make("projectComputer.get", {
		description: "Say how a project's computer stands, a bot's being its default project's.",
		input: aProject,
		output: projectComputerSchema,
		errors: reachRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/projects/:projectId/computer" },
		botLoop: {
			kind: "heldBack",
			reason:
				"How a computer stands is for the members looking after it; a bot works on its computer through its computer tools, which start or wake it as needed.",
		},
	}),
	"projectComputer.setBotAccess": OperationContract.make("projectComputer.setBotAccess", {
		description: "Choose whether one bot in this project may use its computer.",
		input: Schema.Struct({ projectId: uuidSchema, botId: uuidSchema, granted: Schema.Boolean }),
		output: projectComputerSchema,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/computer/bot-access" },
		botLoop: { kind: "heldBack", reason: "Members choose computer access in project settings." },
	}),
	"projectComputer.reset": OperationContract.make("projectComputer.reset", {
		description:
			"Reset a project's idle computer, clearing its working files. Refused while anyone uses it.",
		input: aProject,
		output: projectComputerSchema,
		errors: [...refusals, ClaimLost, ComputerInUse, ComputerUnavailable],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/computer/reset" },
		botLoop: {
			kind: "heldBack",
			reason:
				"Resetting a computer throws away the work on it, the asking turn's included; members do it in the web app.",
		},
	}),
	"projectComputer.upgrade": OperationContract.make("projectComputer.upgrade", {
		description:
			"Move an idle computer's work to a new computer made from the current image. Refused while anyone uses it.",
		input: aProject,
		output: projectComputerSchema,
		errors: upgradeRefusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/computer/upgrade" },
		botLoop: {
			kind: "heldBack",
			reason: "Upgrading closes running programs. Members confirm it in the web app.",
		},
	}),
	"projectComputer.forceChange": OperationContract.make("projectComputer.forceChange", {
		description:
			"Reset or upgrade a busy computer after confirming the sessions and bot work to interrupt.",
		input: Schema.Struct({
			projectId: uuidSchema,
			action: Schema.Literals(["reset", "upgrade"]),
			confirmation: computerConfirmationSchema,
		}),
		output: projectComputerSchema,
		errors: upgradeRefusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/computer/force-change" },
		botLoop: signedInMemberOnly,
	}),
	"projectComputer.network": OperationContract.make("projectComputer.network", {
		description:
			"Show which hosts a project's computer may reach: the workspace's, and those the project added.",
		input: aProject,
		output: projectComputerNetworkSchema,
		errors: reachRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/projects/:projectId/computer/network" },
		botLoop: toldEachTurn("which hosts its computer may reach"),
	}),
	"projectComputer.addHost": OperationContract.make("projectComputer.addHost", {
		description:
			"Let a project's computer reach a host, beyond what the workspace allows. A host the workspace blocked is refused.",
		input: Schema.Struct({ projectId: uuidSchema, ...newComputerHostSchema.fields }),
		output: projectComputerNetworkSchema,
		errors: [...refusals, ComputerHostBlocked],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/projects/:projectId/computer/network/hosts" },
		botLoop: changesAllowedHosts,
	}),
	"projectComputer.removeHost": OperationContract.make("projectComputer.removeHost", {
		description: "Take a host off the hosts a project's computer may reach beyond the workspace's.",
		input: aProjectHost,
		output: projectComputerNetworkSchema,
		errors: refusals,
		changes: true,
		http: {
			kind: "offered",
			method: "DELETE",
			path: "/projects/:projectId/computer/network/hosts/:host",
		},
		botLoop: changesAllowedHosts,
	}),
	"computers.runCommand": OperationContract.make("computers.runCommand", {
		description: `Run a bash command on this project's Linux computer. See the computer note for working folders and what gets cleared. Use cd or export in the same command that needs it. Returns the exit code and the end of stdout and stderr. A command still running at its timeout is stopped. Your turn waits on every command, and no one hears from you until it ends, so keep waits short: sleep or poll for a few seconds while something starts up, never minutes for a member or another system to respond. When something will only be ready later, say what you're waiting for and end your turn. It can't ask a member anything, so pass flags that skip prompts. For web pages, use the browser_ tools. Commands run without a screen; when a chat needs one for something other than the browser, and the computer has sugabots-desktop, run "sugabots-desktop start" to get a desktop, set the DISPLAY it prints for the programs you start, and use scrot to take screenshots and xdotool to click and type. Stop it with "sugabots-desktop stop <number>" when you're done.`,
		input: Schema.Struct({
			command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(20_000)).annotate({
				description: "The bash command to run",
			}),
			timeout_seconds: Schema.Int.check(
				Schema.isBetween({ minimum: 1, maximum: MAX_COMMAND_TIMEOUT_SECONDS }),
			)
				.annotate({
					description: "How long it may run before it is stopped",
					default: DEFAULT_COMMAND_TIMEOUT_SECONDS,
				})
				.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_COMMAND_TIMEOUT_SECONDS))),
		}),
		output: Schema.Union([
			Schema.Struct({
				exitCode: Schema.Int,
				stdout: Schema.String,
				stderr: Schema.String,
				...arrivalNote,
			}),
			Schema.Struct({
				timedOut: Schema.Literal(true),
				stdout: Schema.String,
				stderr: Schema.String,
				...arrivalNote,
			}),
			computerFailedSchema,
		]),
		errors: computerUseRefusals,
		changes: true,
		http: heldForBots("its terminal"),
		botLoop: worksOnComputer("run_command", "outsideRuns", { personalBotAsks: true }),
	}),
	"computers.readFile": OperationContract.make("computers.readFile", {
		description:
			"Read a file on your computer: a text file as text, or, when you can look at images, an image (PNG, JPEG, GIF or WebP), such as a screenshot. Long text files are cut off; use run_command with head, tail or grep for parts of them.",
		input: Schema.Struct({ path: computerPathSchema }),
		output: Schema.Union([
			Schema.Struct({
				content: Schema.String,
				truncated: Schema.optional(Schema.String),
				...arrivalNote,
			}),
			Schema.Struct({
				text: Schema.String,
				images: Schema.Array(shownImageSchema),
				...arrivalNote,
			}),
			computerFailedSchema,
		]),
		errors: computerUseRefusals,
		changes: false,
		http: heldForBots("its files"),
		botLoop: worksOnComputer("read_file", "never", { personalBotAsks: false }),
	}),
	"computers.writeFile": OperationContract.make("computers.writeFile", {
		description:
			"Write a working copy of a text file on your computer, replacing it if it exists and making its directories.",
		input: Schema.Struct({
			path: computerPathSchema,
			content: Schema.String.check(Schema.isMaxLength(MAX_WRITTEN_CHARACTERS)).annotate({
				description: "The whole of the file's new content",
			}),
		}),
		output: Schema.Union([
			Schema.Struct({ written: Schema.String, ...arrivalNote }),
			computerFailedSchema,
		]),
		errors: computerUseRefusals,
		changes: true,
		http: heldForBots("its files"),
		botLoop: worksOnComputer("write_file", "outsideRuns", { personalBotAsks: true }),
	}),
	"computers.copyChatFile": OperationContract.make("computers.copyChatFile", {
		description:
			"Copy a file in this chat, such as one a member attached, into the chat's folder on your computer, to work on it with commands. Read an attachment with read_chat_file when that can read it. When only a computer can, such as for a spreadsheet or presentation, ask the member before copying it, unless they already asked you to use the computer. Give the file's id, from the line that names it. Returns the copy's path, relative to the chat's folder. A file already copied is left as it is, with any changes made to it, and `alreadyCopied` says so; to start again from the file in the chat, remove the copy and copy the file again.",
		input: Schema.Struct({
			file: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)).annotate({
				description: "The file's id, from the line that names it",
			}),
		}),
		output: Schema.Union([
			Schema.Struct({ path: Schema.String, alreadyCopied: Schema.Boolean, ...arrivalNote }),
			computerFailedSchema,
		]),
		errors: computerUseRefusals,
		changes: true,
		http: heldForBots("its files"),
		botLoop: worksOnComputer("copy_file_to_computer", "outsideRuns", { personalBotAsks: true }),
	}),
	"computers.shareFile": OperationContract.make("computers.shareFile", {
		description: `Save a finished file from your computer in Files and immediately attach it to your reply for everyone in this chat. Use this for a chart, picture or spreadsheet you made. Images appear inline and other files are available to download. Never paste a file's contents, base64 or a link to it into your reply instead. Files up to ${MAX_SHARED_FILE_MEGABYTES} MB, at most ${MAX_ATTACHMENTS_PER_MESSAGE} on one reply.`,
		input: Schema.Struct({
			path: computerPathSchema,
			name: Schema.optional(
				attachmentNameSchema.annotate({
					description: "The name members see, such as chart.png. The file's own name unless given.",
				}),
			),
		}),
		output: Schema.Union([
			Schema.Struct({ shared: Schema.String, file: Schema.String, note: UserText.schema }),
			computerFailedSchema,
		]),
		errors: computerUseRefusals,
		changes: true,
		http: {
			kind: "heldBack",
			reason: "A member attaches a file to their own message instead.",
		},
		botLoop: worksOnComputer("share_file", "never", { personalBotAsks: true }),
	}),
	"computers.useBrowser": OperationContract.make("computers.useBrowser", {
		description:
			"Use the browser the bot drives on its own desktop in its computer, in this chat, with one of the browser_ tools.",
		input: Schema.Struct({
			tool: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
			arguments: Schema.Record(Schema.String, Schema.Unknown),
		}),
		output: Schema.Union([
			Schema.Struct({
				text: Schema.String,
				images: Schema.optional(Schema.Array(shownImageSchema)),
			}),
			computerFailedSchema,
		]),
		errors: computerUseRefusals,
		changes: true,
		http: heldForBots("its browser"),
		botLoop: worksOnComputer("browser_*", "outsideRuns", { personalBotAsks: true }),
	}),
	"computers.requestHost": OperationContract.make("computers.requestHost", {
		description:
			"Ask to add a host to this project's allowed hosts. A project Manager decides for a project members made, and whoever can change the bot's settings decides for its own computer. Your reply waits for the decision. Ask only for a host the chat needs, by name. Use a wildcard such as *.example.com only when the chat needs many subdomains. A host the workspace has blocked is refused at once.",
		input: Schema.Struct({
			host: computerHostSchema.annotate({
				description:
					"The host's name in lowercase, such as api.example.com; *.example.com covers its subdomains but not example.com itself",
			}),
		}),
		output: Schema.Union([
			Schema.Struct({
				status: Schema.Literal("allowed"),
				host: Schema.String,
				note: UserText.schema,
			}),
			computerFailedSchema,
		]),
		errors: [...computerUseRefusals, ComputerHostBlocked],
		changes: true,
		http: {
			kind: "heldBack",
			reason:
				"Only a bot asks for a host; a member who may change the project's allowed hosts adds one with projectComputer.addHost.",
		},
		botLoop: {
			kind: "offered",
			tool: HOST_REQUEST_TOOL,
			offeredIn: "everywhere",
			approval: { kind: "always", approvers: "computerManagers" },
			personalBotAsks: true,
		},
	}),
} as const;
