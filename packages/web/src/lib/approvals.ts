import { APPROVAL_LIFETIME_DAYS, type ChatDetails, type ToolCallPart } from "@sugabots/contracts";

/** What a member may decide in a chat, as its details say. */
export type ApprovalPermissions = NonNullable<ChatDetails["permissions"]>;

/**
 * Whether the member may answer `call`'s approval, made in the reply
 * `replyId`: whether they approve that reply's calls, or, for a request to
 * change the computer the bot works on, whether they manage that computer,
 * which is the chat's project's.
 */
export function mayAnswer(
	call: ToolCallPart,
	replyId: string,
	permissions: ApprovalPermissions | undefined,
) {
	return call.approval?.approvers === "computer-managers"
		? (permissions?.approveComputerRequests ?? false)
		: (permissions?.approveToolCallsIn.includes(replyId) ?? false);
}

/** Who a member who may not answer `call` is waiting for. */
export function awaitedApprovers(call: ToolCallPart) {
	return call.approval?.approvers === "computer-managers"
		? "Waiting for someone who manages this computer."
		: "Waiting for someone with permission to answer this.";
}

export function routineChangeMessage({ approval, input }: ToolCallPart) {
	switch (approval?.routineChange) {
		case "add":
			return "Adds the automation's first routine.";
		case "replace":
			if (
				input &&
				typeof input === "object" &&
				"routineTimeZone" in input &&
				!("routineExpression" in input)
			)
				return "Changes the routine's time zone.";
			return "Replaces the automation's existing routine.";
		default:
			return undefined;
	}
}

export function closedApprovalMessage(call: ToolCallPart, botName: string): string {
	const reason = call.approval?.closedBecause;
	switch (reason) {
		case "newMessage":
			return `No longer waiting. A new message reached ${botName}.`;
		case "botStopped":
			return `No longer waiting. ${botName} was stopped.`;
		case "approvalExpired":
			return `No longer waiting. Nobody answered within ${APPROVAL_LIFETIME_DAYS} days. Ask ${botName} to try again.`;
		case "automationRunEnded":
			return "No longer waiting. The automation run ended. Start a new run if you still need this done.";
		case "chatUnavailable":
			return `No longer waiting. This chat is no longer available. If you can still talk to ${botName}, start a new chat.`;
		case "replyFailed":
			return `No longer waiting. ${botName} couldn't finish. Check what ${botName} already did before asking again.`;
		case "projectAccessChanged":
			return "This approval was closed because project access or the bot’s settings changed. Ask the bot to try again.";
		case "briefDestinationChanged":
			return `This approval was closed because the chat ${botName} wanted to start changed. Ask ${botName} to try again.`;
		case "briefRecipientHasNoModel":
			return `This approval was closed because the bot ${botName} wanted to brief has no model chosen. Whoever manages that bot can choose one in its settings, then ask ${botName} to try again.`;
		case "automationRoutineChanged":
			return `This approval was closed because the automation's routine changed. Ask ${botName} to try again.`;
		case "automationRoutineTimeZoneChanged":
			return `This approval was closed because the routine's time zone changed. Ask ${botName} to try again.`;
		case "connectorChanged":
			return `This approval was closed because the connector or its tool settings changed. Ask ${botName} to try again.`;
		case "connectorOff":
			return "This approval was closed because the connector is off or its tool is set to Deny. Ask whoever manages the connector to check its settings. Only a project Manager who is also the workspace owner or an admin can turn on a bot's own connector in a project.";
		case "computerTargetChanged":
			return `This approval was closed because the computer ${botName} wanted to use changed. Ask ${botName} to try again.`;
		case "automationRemoved":
			return "This approval was closed because the automation was removed.";
		case "botCanNoLongerJoinProject":
			return `This approval was closed because that bot can't join the project. Ask ${botName} to add a Shared bot instead.`;
		case "botCanNoLongerLeadProject":
			return `This approval was closed because that bot can't be added to the new project. Ask ${botName} to choose another Shared bot.`;
		case "fileDeleted":
			return `This approval was closed because the file ${botName} wanted to change was deleted.`;
		case "projectCannotBeJoined":
			return "This approval was closed because the project was deleted or can no longer be joined.";
		case "toolSwitchedOff":
			return `This approval was closed because the tool is now off. Whoever manages ${botName} can turn it back on in its settings.`;
		case "computerUseChanged":
			return `This approval was closed because ${botName} can no longer use the computer. Whoever manages ${botName} can turn computer use back on in its settings.`;
		case "noComputerProvider":
			return "This approval was closed because the workspace has no enabled computer provider. The workspace's owner or an admin can turn one on.";
		case "hostBlocked":
			return "This approval was closed because the workspace now blocks the requested host. The workspace's owner or an admin can unblock it.";
		case "withdrawn":
		case undefined:
			return "No longer waiting for approval.";
		default:
			return reason satisfies never;
	}
}
