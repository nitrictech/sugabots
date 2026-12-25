/**
 * The approvals operations' contracts, each with its decisions in the exposure manifest.
 * `index.ts` spreads them, so adding an operation here touches no other file.
 */

import { Schema } from "effect";
import { toolApprovalDecisionSchema } from "../approvals.ts";
import { ToolApprovalConflict, ToolApprovalNotFound } from "../errors/approvals.ts";
import { ConnectorToolsUnavailable } from "../errors/connectors.ts";
import { ActionForbidden, ResourceHidden } from "../errors/proofs.ts";
import { uuidOrStringSchema } from "../uuid.ts";
import { OperationContract } from "./operation.ts";

export const approvalsContracts = {
	"approvals.decide": OperationContract.make("approvals.decide", {
		description:
			"Allow or deny the exact tool call shown. For a host request in a project members made, a project Manager decides. In a bot's default project, whoever can change the bot's settings decides. For other calls from a personal bot, its creator decides. For other calls made by an automation, the workspace's owner and admins and the bot's creator who can manage it may decide if they can read the run's chat. For other calls, the member whose message the bot is answering decides.",
		input: Schema.Struct({
			toolCallId: uuidOrStringSchema,
			/**
			 * The approval the member was shown (the call's `approval.id`). A call
			 * asked again, such as after its computer was replaced, has a new one,
			 * so a decision on the request it replaced decides nothing.
			 */
			approvalId: Schema.String,
			...toolApprovalDecisionSchema.fields,
			/** Required when approving a draft's proposed instructions for the whole workspace. */
			approveAndPublish: Schema.optionalKey(Schema.Literal(true)),
		}),
		output: Schema.Void,
		errors: [
			ResourceHidden,
			ActionForbidden,
			ToolApprovalNotFound,
			ToolApprovalConflict,
			ConnectorToolsUnavailable,
		],
		changes: true,
		http: {
			kind: "offered",
			method: "POST",
			path: "/tool-calls/:toolCallId/approval",
			status: 202,
		},
		botLoop: {
			kind: "heldBack",
			reason: "Only a member decides an approval; a bot never decides one, its own or another's.",
		},
	}),
} as const;
