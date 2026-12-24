/**
 * The workspace operations' contracts, each with its decisions in the exposure manifest.
 * `index.ts` spreads them, so adding an operation here touches no other file.
 */

import { Schema } from "effect";
import { currentUserSchema, userNameSchema } from "../api.ts";
import { BotManagerIneligible, LastBotManager } from "../errors/bots.ts";
import { ClaimLost, ComputerMadeMeanwhile, ComputerUnavailable } from "../errors/computers.ts";
import {
	LastProjectManager,
	NotInProject,
	NotInWorkspace,
	ProjectManagerIneligible,
} from "../errors/projects.ts";
import {
	ActionForbidden,
	ApprovalNeeded,
	ApprovalRefused,
	ResourceHidden,
} from "../errors/proofs.ts";
import {
	AlreadyInvited,
	AlreadyInWorkspace,
	EmailUnverified,
	InvalidManagerReplacements,
	MembershipRemovalPending,
	NoModelChosen,
	NotReadyToFinish,
	OwnerStays,
	ReferralsOff,
	SearchTookTooLong,
	SlugShapedLikeUuid,
	SlugTaken,
	TimeZoneUnknown,
} from "../errors/workspace.ts";
import { FILE_READ_TOOL } from "../files.ts";
import {
	acceptedInvitationSchema,
	invitationPreviewSchema,
	managerReplacementSchema,
	membershipDepartureSchema,
	membershipSchema,
	newWorkspaceInvitationSchema,
	newWorkspaceSchema,
	ownershipHandOverSchema,
	requiredReplacementSchema,
	roleChangeSchema,
	workspaceDetailsSchema,
	workspaceInvitationSchema,
	workspaceSchema,
	workspaceTimeZoneChangeSchema,
	workspaceTimeZoneSchema,
} from "../membership.ts";
import { referralLinkSchema, resetReferralLinkSchema } from "../referrals.ts";
import { resourceUsageSchema, usageQuerySchema, workspaceUsageSchema } from "../usage.ts";
import { uuidSchema } from "../uuid.ts";
import { accessChangeSchema, workspaceAccessListSchema } from "../workspace-access.ts";
import { workspaceGuideSchema } from "../workspace-guide.ts";
import { workspaceSearchQuerySchema, workspaceSearchResultsSchema } from "../workspace-search.ts";
import { completeWorkspaceSetupSchema } from "../workspace-setup.ts";
import {
	workspaceAccessSchema,
	workspaceIdOrSlugSchema,
	workspacePinSchema,
} from "../workspaces.ts";
import { signedInMemberOnly } from "./exposure.ts";
import { OperationContract } from "./operation.ts";

/** How an operation only a signed-in user may call refuses anyone else. */
const signInRefusals = [ActionForbidden] as const;

/** How an operation that proves what it may do in a workspace refuses. */
const workspaceRefusals = [ResourceHidden, ActionForbidden] as const;

const removalErrors = [...workspaceRefusals, LastProjectManager, LastBotManager] as const;

const memberRemoval = {
	kind: "heldBack",
	reason: "Only a signed-in Owner or Admin can remove a member or choose replacement Managers.",
} as const;

/** A workspace, by its id or its slug. */
const aWorkspace = Schema.Struct({ workspace: workspaceIdOrSlugSchema });

/** A membership of a workspace, by its id. */
const aMembership = Schema.Struct({ workspace: workspaceIdOrSlugSchema, membershipId: uuidSchema });

/** An invitation, by its id. */
const anInvitation = Schema.Struct({ invitationId: uuidSchema });

/** Nothing: the operation acts on the signed-in user. */
const nothing = Schema.Struct({});

/** Held back: only the user an invitation is addressed to answers it, before they are in its workspace. */
const answersInvitation = {
	kind: "heldBack",
	reason: "Only the signed-in user the invitation is addressed to can answer it.",
} as const;

/** Held back: a referral link is its user's own, to send from the web app. */
const ownReferralLink = {
	kind: "heldBack",
	reason: "Users share their own referral links from the web app.",
} as const;

export const workspaceContracts = {
	"workspaces.guide": OperationContract.make("workspaces.guide", {
		description:
			"Find projects and bots by name and description. Use a project id to search that project. Request includeActivity only to ask the member for permission to read their unread mentions, waiting approvals and failing automations in this bot’s direct chats with them and permitted projects. Other direct chats and denied projects are excluded.",
		input: Schema.Struct({ includeActivity: Schema.optional(Schema.Boolean) }),
		output: workspaceGuideSchema,
		errors: [...workspaceRefusals, ApprovalNeeded, ApprovalRefused],
		changes: false,
		http: {
			kind: "heldBack",
			reason: "The web app lists projects, bots and activity separately.",
		},
		botLoop: {
			kind: "offered",
			tool: "workspace_guide",
			offeredIn: "memberBounds",
			approval: { kind: "byProjectAccess" },
			personalBotAsks: false,
		},
	}),
	"workspaces.movePin": OperationContract.make("workspaces.movePin", {
		description:
			"Move one of your pins before another pin, or to the end when before is null. A pin removed in another session stays removed.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			pin: workspacePinSchema,
			before: Schema.NullOr(workspacePinSchema),
		}),
		output: Schema.Void,
		errors: workspaceRefusals,
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspaces/:workspace/pins/move" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.search": OperationContract.make("workspaces.search", {
		description:
			"Find what you can reach in the workspace by the words given, best first: chats, automations and files whose names hold every word, a chat also by who has taken part in it, and messages that say them. An automation's runs are found once, at the newest run that matched.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema, query: workspaceSearchQuerySchema }),
		output: workspaceSearchResultsSchema,
		errors: [...workspaceRefusals, SearchTookTooLong],
		changes: false,
		// A POST, so what a member searches for stays out of addresses and the logs that keep them.
		http: { kind: "offered", method: "POST", path: "/workspaces/:workspace/search" },
		botLoop: {
			kind: "coveredBy",
			operation: "workspaces.searchInChat",
			reason: "The tool searches the workspace the bot works in, with fewer and shorter results.",
		},
	}),
	"workspaces.searchInChat": OperationContract.make("workspaces.searchInChat", {
		description: `Search the workspace you work in, as far as this chat lets you reach: chats, automations and files whose names hold every word, a chat also by who has taken part in it, and messages that say them, other than this chat's recent ones, which you already have. Returns up to 5 of each kind, best first. An automation's runs are found once, at the newest run that matched. Read on with search_history, giving a result's chatId, and for an automation's run also its runChatId, where the run's own messages are; or with ${FILE_READ_TOOL}, giving a written file's id. In a direct chat, cite the source link keyed by the matching message, chat, automation or file id.`,
		input: Schema.Struct({
			query: workspaceSearchQuerySchema,
			projectId: Schema.optional(
				uuidSchema.annotate({
					description:
						"In a direct chat, use the id from workspace_guide to search just the project the member asked about. Omit it to search across permitted projects.",
				}),
			),
		}),
		output: Schema.Struct({
			...workspaceSearchResultsSchema.fields,
			sources: Schema.optional(Schema.Record(uuidSchema, Schema.String)),
		}),
		errors: [...workspaceRefusals, SearchTookTooLong, ApprovalNeeded, ApprovalRefused],
		changes: false,
		http: { kind: "heldBack", reason: "The HTTP API searches a workspace by its id or address." },
		botLoop: {
			kind: "offered",
			tool: "search_workspace",
			offeredIn: "everywhere",
			approval: { kind: "byProjectAccess" },
			personalBotAsks: false,
		},
	}),
	"workspaces.list": OperationContract.make("workspaces.list", {
		description: "List the workspaces you are in, in the order you joined them.",
		input: nothing,
		output: Schema.Array(workspaceSchema),
		errors: signInRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces" },
		botLoop: {
			kind: "heldBack",
			reason: "Only a signed-in user can list their workspaces.",
		},
	}),
	"workspaces.create": OperationContract.make("workspaces.create", {
		description: "Make a workspace, owned by you, with its system bots and built-in providers.",
		input: newWorkspaceSchema,
		output: workspaceSchema,
		errors: [...signInRefusals, SlugTaken, SlugShapedLikeUuid, TimeZoneUnknown],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspaces", status: 201 },
		botLoop: {
			kind: "heldBack",
			reason: "Only a signed-in user can create a workspace.",
		},
	}),
	"workspaces.update": OperationContract.make("workspaces.update", {
		description: "Rename the workspace, or change its address.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema, ...workspaceDetailsSchema.fields }),
		output: workspaceSchema,
		errors: [...workspaceRefusals, SlugTaken, SlugShapedLikeUuid],
		changes: true,
		http: { kind: "offered", method: "PATCH", path: "/workspaces/:workspace" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.timeZone": OperationContract.make("workspaces.timeZone", {
		description:
			"Read the workspace's time zone, and how many automations have a routine in it, which move with it.",
		input: aWorkspace,
		output: workspaceTimeZoneSchema,
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/time-zone" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.changeTimeZone": OperationContract.make("workspaces.changeTimeZone", {
		description:
			"Move the workspace to another time zone, with its automations' routines in its old one.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			...workspaceTimeZoneChangeSchema.fields,
		}),
		output: Schema.Void,
		errors: [...workspaceRefusals, TimeZoneUnknown],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/workspaces/:workspace/time-zone" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.delete": OperationContract.make("workspaces.delete", {
		description:
			"Delete the workspace, with its projects, bots, chats and providers. A recorded deletion resumes when the computer provider is reachable.",
		input: aWorkspace,
		output: Schema.Void,
		errors: [...workspaceRefusals, ComputerUnavailable, ComputerMadeMeanwhile, ClaimLost],
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/workspaces/:workspace" },
		botLoop: {
			kind: "heldBack",
			reason:
				"Deleting a workspace deletes everything in it, every bot included; its owner does it in the web app.",
		},
	}),
	"workspaces.memberships": OperationContract.make("workspaces.memberships", {
		description: "List who is in the workspace, with their roles, in the order they joined.",
		input: aWorkspace,
		output: Schema.Array(membershipSchema),
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/memberships" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.listAccess": OperationContract.make("workspaces.listAccess", {
		description: "Inspect project and bot access and configuration metadata in Workspace Settings.",
		input: aWorkspace,
		output: workspaceAccessListSchema,
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/access" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.changeAccess": OperationContract.make("workspaces.changeAccess", {
		description:
			"Change a workspace member’s project access or appointment as a Shared bot Manager.",
		input: Schema.Struct({ ...aMembership.fields, change: accessChangeSchema }),
		output: Schema.Void,
		errors: [
			...workspaceRefusals,
			NotInWorkspace,
			NotInProject,
			LastProjectManager,
			ProjectManagerIneligible,
			LastBotManager,
			BotManagerIneligible,
		],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspaces/:workspace/access" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.changeRole": OperationContract.make("workspaces.changeRole", {
		description:
			"Assign the Member or Admin role. Only the Owner can change who is an Admin. Use handover to change the Owner.",
		input: Schema.Struct({ ...aMembership.fields, ...roleChangeSchema.fields }),
		output: Schema.Void,
		errors: workspaceRefusals,
		changes: true,
		http: {
			kind: "offered",
			method: "PATCH",
			path: "/workspaces/:workspace/memberships/:membershipId",
		},
		botLoop: signedInMemberOnly,
	}),
	"workspaces.requiredReplacements": OperationContract.make("workspaces.requiredReplacements", {
		description:
			"List the projects and Shared bots that would lose their only Manager if this member were removed.",
		input: aMembership,
		output: Schema.Array(requiredReplacementSchema),
		errors: workspaceRefusals,
		changes: false,
		http: {
			kind: "offered",
			method: "GET",
			path: "/workspaces/:workspace/memberships/:membershipId/manager-replacements",
		},
		botLoop: memberRemoval,
	}),
	"workspaces.removeWithReplacements": OperationContract.make("workspaces.removeWithReplacements", {
		description:
			"Assign a replacement for every project and Shared bot losing its only Manager and remove the member in one transaction.",
		input: Schema.Struct({
			...aMembership.fields,
			replacements: Schema.NonEmptyArray(managerReplacementSchema),
		}),
		output: membershipDepartureSchema,
		errors: [...removalErrors, InvalidManagerReplacements],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/memberships/:membershipId/remove",
		},
		botLoop: memberRemoval,
	}),
	"workspaces.removeMembership": OperationContract.make("workspaces.removeMembership", {
		description:
			"End a member's workspace access and connector sign-ins immediately. Their private automations stop and stay paused if they rejoin. Cleanup of old Personal Assistants' computers may finish later. Only the owner can remove an admin. Nobody can remove the owner.",
		input: aMembership,
		output: membershipDepartureSchema,
		errors: removalErrors,
		changes: true,
		http: {
			kind: "offered",
			method: "DELETE",
			path: "/workspaces/:workspace/memberships/:membershipId",
		},
		botLoop: memberRemoval,
	}),
	"workspaces.handOverOwnership": OperationContract.make("workspaces.handOverOwnership", {
		description: "Hand ownership to an Admin or someone with the Member role. You become an Admin.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			...ownershipHandOverSchema.fields,
		}),
		output: Schema.Void,
		errors: workspaceRefusals,
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/workspaces/:workspace/owner" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.leave": OperationContract.make("workspaces.leave", {
		description:
			"Leave the workspace immediately. Your connector sign-ins there end. Your private automations stop and stay paused if you rejoin. Cleanup of old Personal Assistants' computers may finish later. The owner must hand over ownership first.",
		input: aWorkspace,
		output: membershipDepartureSchema,
		errors: [...workspaceRefusals, OwnerStays, LastProjectManager, LastBotManager],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspaces/:workspace/leave" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.invitations": OperationContract.make("workspaces.invitations", {
		description: "List the invitations to the workspace still waiting to be accepted.",
		input: aWorkspace,
		output: Schema.Array(workspaceInvitationSchema),
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/invitations" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.invite": OperationContract.make("workspaces.invite", {
		description:
			"Invite someone as a Member or Admin. Only the Owner can send or resend an Admin invitation.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			...newWorkspaceInvitationSchema.fields,
		}),
		output: workspaceInvitationSchema,
		errors: [...workspaceRefusals, AlreadyInWorkspace, AlreadyInvited, MembershipRemovalPending],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/workspaces/:workspace/invitations",
			status: 201,
		},
		botLoop: signedInMemberOnly,
	}),
	"workspaces.cancelInvitation": OperationContract.make("workspaces.cancelInvitation", {
		description:
			"Cancel a pending invitation so its link stops working. Only the Owner can cancel an Admin invitation.",
		input: anInvitation,
		output: Schema.Void,
		errors: workspaceRefusals,
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/invitations/:invitationId" },
		botLoop: signedInMemberOnly,
	}),
	"workspaces.invitation": OperationContract.make("workspaces.invitation", {
		description:
			"Read an invitation sent to you: one still to accept, or one you accepted, whose link leads back into its workspace.",
		input: anInvitation,
		output: invitationPreviewSchema,
		errors: [...workspaceRefusals, EmailUnverified],
		changes: false,
		http: { kind: "offered", method: "GET", path: "/invitations/:invitationId" },
		botLoop: answersInvitation,
	}),
	"workspaces.acceptInvitation": OperationContract.make("workspaces.acceptInvitation", {
		description:
			"Accept an invitation sent to you, joining its workspace, with a starter bot of your own if it offers a model. Accepting again changes nothing.",
		input: anInvitation,
		output: acceptedInvitationSchema,
		errors: [...workspaceRefusals, EmailUnverified],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/invitations/:invitationId/accept" },
		botLoop: answersInvitation,
	}),
	"workspaceSetup.complete": OperationContract.make("workspaceSetup.complete", {
		description:
			"Finish setting up the workspace with the first bot you made there, whose model becomes the workspace's default and every system bot's.",
		input: completeWorkspaceSetupSchema,
		output: Schema.Void,
		errors: [...workspaceRefusals, NotReadyToFinish, NoModelChosen],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspace-setup/complete" },
		botLoop: {
			kind: "heldBack",
			reason:
				"Finishing a workspace's setup is the last step of the web app's setup flow, taken by the member setting it up.",
		},
	}),
	"referrals.link": OperationContract.make("referrals.link", {
		description:
			"Read the link you can send someone to let them sign up, or none when sign-up isn't by referral.",
		input: nothing,
		output: referralLinkSchema,
		errors: signInRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/referral-link" },
		botLoop: ownReferralLink,
	}),
	"referrals.resetLink": OperationContract.make("referrals.resetLink", {
		description: "Stop your referral link working, and make the one that replaces it.",
		input: nothing,
		output: resetReferralLinkSchema,
		errors: [...signInRefusals, ReferralsOff],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/referral-link/reset" },
		botLoop: ownReferralLink,
	}),
	"usage.byResource": OperationContract.make("usage.byResource", {
		description:
			"Read model requests and costs for retained project chats and all recorded bot turns in Workspace Settings.",
		input: aWorkspace,
		output: resourceUsageSchema,
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/usage/by-resource" },
		botLoop: signedInMemberOnly,
	}),
	"usage.month": OperationContract.make("usage.month", {
		description:
			"Read one month of model requests and costs by day, bot and model in the report's time zone.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema, ...usageQuerySchema.fields }),
		output: workspaceUsageSchema,
		errors: [...workspaceRefusals, TimeZoneUnknown],
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/usage" },
		botLoop: signedInMemberOnly,
	}),
	"system.workspaceAccess": OperationContract.make("system.workspaceAccess", {
		description: "Read your role in the workspace, and what it lets you do there.",
		input: aWorkspace,
		output: workspaceAccessSchema,
		errors: workspaceRefusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/me" },
		botLoop: {
			kind: "heldBack",
			reason:
				"It tells the web app which controls to draw; a bot's tools prove what they may do as they run.",
		},
	}),
	"system.rename": OperationContract.make("system.rename", {
		description:
			"Change your own name, which other members see in every workspace you are in, and which makes your handle.",
		input: Schema.Struct({ name: userNameSchema }),
		output: currentUserSchema,
		errors: [ActionForbidden],
		changes: true,
		http: {
			kind: "ownEndpoint",
			reason: "Renaming renews the session's cookie, which caches the user's name.",
		},
		botLoop: {
			kind: "heldBack",
			reason: "Only the signed-in user may change their name.",
		},
	}),
} as const;
