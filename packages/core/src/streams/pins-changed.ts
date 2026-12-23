import { streamEvent, userStream } from "@sugabots/contracts";
import type { PendingEvent } from "../database/events/outbox.ts";

/** Only this member's other sessions need to refresh their list of shortcuts. */
export function pinsChanged(
	memberId: string,
	workspaceId: string,
	kind: "project" | "bot",
): PendingEvent {
	return {
		stream: userStream(memberId),
		event: streamEvent("pins.changed", { workspaceId, kind }),
	};
}
