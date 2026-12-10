import { DisplayName, type DomainError, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";

export class Offline
	extends Schema.TaggedError<Offline>()("LinkedComputerOffline", {})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`Your computer isn't connected. Open the Sugabots app on it and try again.`;
	}
}

export class UnknownOutcome
	extends Schema.TaggedError<UnknownOutcome>()("LinkedComputerUnknownOutcome", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`Your computer didn't finish answering. The request may have run.`;
	}
}

export class RequestFailed
	extends Schema.TaggedError<RequestFailed>()("LinkedComputerRequestFailed", {
		reason: Schema.String,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	get userMessage() {
		return userText`The request to your computer failed.`;
	}
}

/** The gateway's current definition requires arguments the call didn't include. */
export class MissingArguments
	extends Schema.TaggedError<MissingArguments>()("LinkedComputerMissingArguments", {
		arguments: Schema.Array(Schema.String),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`This tool needs ${DisplayName.fromRecord(this.arguments.join(", "))}. Search for the tool and try again with those arguments.`;
	}
}
