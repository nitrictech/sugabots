import { MCPClientError } from "@ai-sdk/mcp";
import { type DomainError, UserText, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";
import { causesOf } from "../causes.ts";
import { EgressRefused } from "../network/egress.ts";
import { needsSignIn, RequestSignInFailed, SignInRequired } from "./oauth.ts";

/**
 * A tool call that changed nothing: it was never sent, or the server refused
 * its sign-in. Only code that knows which requests were sent may make one,
 * since the same `cause` can follow a request the server acted on.
 */
export class ConnectorCallNotMade
	extends Schema.TaggedError<ConnectorCallNotMade>()("ConnectorCallNotMade", {
		cause: Schema.Defect(),
		reason: Schema.optional(UserText.schema),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override readonly message = "The connector's tool call was not made";
	get userMessage() {
		if (this.reason) return this.reason;
		const refusal = causesOf(this.cause).find((cause) => cause instanceof EgressRefused);
		if (refusal) return refusal.userMessage;
		if (needsSignIn(this.cause)) return new SignInRequired().userMessage;
		if (signInRefused(this.cause)) {
			return userText`The connector's server didn't accept its sign-in, so the call wasn't made. Check the connector's sign-in, then try again.`;
		}
		return userText`The connector couldn't be reached, so the call wasn't made. Try again later.`;
	}
}

/** Whether a request failed because the server refused its sign-in, with HTTP 401. */
export function signInRefused(cause: unknown): boolean {
	return causesOf(cause).some(
		(current) =>
			current instanceof RequestSignInFailed ||
			(MCPClientError.isInstance(current) && current.statusCode === 401),
	);
}

/** Whether the network policy stopped a request before it was sent. */
export function stoppedByEgress(cause: unknown): boolean {
	return causesOf(cause).some((current) => current instanceof EgressRefused);
}
