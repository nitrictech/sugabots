/**
 * The errors the workspace operations can fail with: `Schema.TaggedError` classes
 * implementing `DomainError`.
 */

import { type DomainError, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";

export class InvalidManagerReplacements
	extends Schema.TaggedError<InvalidManagerReplacements>()("InvalidManagerReplacements", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The replacements must match the current projects, Shared bots and eligible Managers";
	}
	get userMessage() {
		return userText`Reopen the removal dialog and choose an eligible Manager for each listed project and bot.`;
	}
}

/** A lost response can leave an address change pending. */
export class WorkspaceAddressUnavailable
	extends Schema.TaggedError<WorkspaceAddressUnavailable>()("WorkspaceAddressUnavailable", {})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override get message() {
		return "The server could not confirm the workspace address";
	}
	get userMessage() {
		return userText`We couldn't confirm the workspace address. Check your workspace list before trying again.`;
	}
}

/** Another workspace has the address. */
export class SlugTaken
	extends Schema.TaggedError<SlugTaken>()("SlugTaken", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "Another workspace has the address";
	}
	get userMessage() {
		return userText`That address is taken by another workspace`;
	}
}

/** The API reads a UUID-shaped workspace reference as an id, so such a slug would be unreachable. */
export class SlugShapedLikeUuid
	extends Schema.TaggedError<SlugShapedLikeUuid>()("SlugShapedLikeUuid", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The workspace address is shaped like a UUID";
	}
	get userMessage() {
		return userText`A workspace address can't be shaped like a UUID`;
	}
}

/**
 * The server needs the time zone for scheduling and daily usage reports.
 */
export class TimeZoneUnknown
	extends Schema.TaggedError<TimeZoneUnknown>()("TimeZoneUnknown", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The server doesn't know the time zone";
	}
	get userMessage() {
		return userText`That time zone isn't one the server knows`;
	}
}

/** The owner cannot leave: ownership has to be handed on first. */
export class OwnerStays
	extends Schema.TaggedError<OwnerStays>()("OwnerStays", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The owner stays until they hand ownership over";
	}
	get userMessage() {
		return userText`The owner stays until they hand ownership over to somebody else`;
	}
}

/** Somebody with the invited address is in the workspace already. */
export class AlreadyInWorkspace
	extends Schema.TaggedError<AlreadyInWorkspace>()("AlreadyInWorkspace", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "A member with the invited address is in the workspace";
	}
	get userMessage() {
		return userText`They're already in this workspace`;
	}
}

export class MembershipRemovalPending
	extends Schema.TaggedError<MembershipRemovalPending>()("MembershipRemovalPending", {})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The membership for the invited address is still being removed";
	}
	get userMessage() {
		return userText`Their removal is still finishing. Try inviting them again shortly.`;
	}
}

/** An invitation to the address is pending, and this one isn't sent again. */
export class AlreadyInvited
	extends Schema.TaggedError<AlreadyInvited>()("AlreadyInvited", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "An invitation to the address is pending";
	}
	get userMessage() {
		return userText`They have already been invited`;
	}
}

/** The invitation is addressed to the member, whose account hasn't proved the address yet. */
export class EmailUnverified
	extends Schema.TaggedError<EmailUnverified>()("EmailUnverified", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The invitee's account hasn't verified its email address";
	}
	get userMessage() {
		return userText`Verify your email address before accepting this invitation`;
	}
}

/** The bot named is not one this member may finish workspace setup with. */
export class NotReadyToFinish
	extends Schema.TaggedError<NotReadyToFinish>()("NotReadyToFinish", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The bot named isn't one the member made in the workspace";
	}
	get userMessage() {
		return userText`Finish creating your bot first`;
	}
}

/** The first bot runs on no model, or on one the workspace does not offer. */
export class NoModelChosen
	extends Schema.TaggedError<NoModelChosen>()("NoModelChosen", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The first bot runs on no model the workspace offers";
	}
	get userMessage() {
		return userText`Choose a model for your first bot first`;
	}
}

/** The server doesn't sign members up by referral, so nobody has a referral link. */
export class ReferralsOff
	extends Schema.TaggedError<ReferralsOff>()("ReferralsOff", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "Sign-up isn't by referral on this server";
	}
	get userMessage() {
		return userText`This server doesn't sign members up by referral.`;
	}
}

/**
 * A search of the workspace ran past its time limit: its words matched too
 * much to rank in time.
 */
export class SearchTookTooLong
	extends Schema.TaggedError<SearchTookTooLong>()("SearchTookTooLong", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "A search of the workspace ran past its time limit";
	}
	get userMessage() {
		return userText`That search took too long. Try more specific words.`;
	}
}
