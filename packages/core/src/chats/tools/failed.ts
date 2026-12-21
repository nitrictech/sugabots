import { type DomainError, UserText, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";

/** What the bot is told when a tool couldn't do its work. */
export interface Failed {
	readonly status: "failed";
	readonly error: UserText;
}

/** A failure described by Sugabots, distinct from an untrusted connector response. */
export class ToolFailure implements Failed {
	readonly status = "failed";
	readonly error: UserText;
	readonly #changePossible: boolean;

	constructor(error: UserText, changePossible = false) {
		this.error = error;
		this.#changePossible = changePossible;
	}

	get changePossible() {
		return this.#changePossible;
	}
}

export const failed = (error: UserText, changePossible = false): Failed =>
	new ToolFailure(error, changePossible);

export class ExternalChangeUncertain
	extends Schema.TaggedError<ExternalChangeUncertain>()("ExternalChangeUncertain", {})
	implements DomainError
{
	readonly isRetryable = false;
	readonly userMessage =
		userText`The external change may have succeeded. Check the service before asking the bot to try again.`;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override readonly message = "The connector did not confirm the outcome of an external change";
}

/** Recognizes the public error saved with a failed call, after JSON serialization. */
export const isExternalChangeUncertain = Schema.is(
	Schema.Struct({ _tag: Schema.Literal("ExternalChangeUncertain") }),
);

export class ToolCallError
	extends Schema.TaggedError<ToolCallError>()("ToolCallError", { userMessage: UserText.schema })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return this.userMessage;
	}
}
