import { type DomainError, userText } from "@sugabots/errors";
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
