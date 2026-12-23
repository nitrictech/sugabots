import type { ApiFailure } from "@sugabots/contracts/http";
import { isApiFailure } from "@sugabots/sdk";

/** What a page says when a request it needed never reached the API. */
export const API_DID_NOT_ANSWER = "Couldn't reach Sugabots. Reload the page to try again.";

// biome-ignore lint/plugin/errors-implement-domain-error: The UI uses this signal while its workspace is loading.
export class NotReadyError extends Error {
	constructor() {
		super("Workspace not ready");
		this.name = "NotReadyError";
	}
}

/**
 * What to put in front of somebody when a request fails: the API's own
 * message, or the screen's wording for that failure in `instead`, such as
 * what a `Conflict` means where a project is being named. Anything that is
 * not one of the API's failures never reached it, so it gets the one message
 * that is true of all of them.
 */
export function failureMessage(
	failure: unknown,
	instead: Partial<Record<ApiFailure["_tag"], string>> = {},
): string {
	if (failure instanceof NotReadyError) {
		return "Your workspace isn't ready yet";
	}
	if (!isApiFailure(failure)) {
		return "Couldn't reach Sugabots";
	}
	return instead[failure._tag] ?? failure.message;
}

/** A refusal revokes cached access. An outage leaves a previously loaded page open. */
export function isAccessDenied(error: unknown): boolean {
	return (
		isApiFailure(error) &&
		(error._tag === "Forbidden" || error._tag === "NotFound" || error._tag === "Unauthorized")
	);
}
