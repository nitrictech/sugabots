import { API_BASE_PATH } from "@sugabots/contracts/http/base-path";

/** The gateway replaces these values on every request. Only private
 * bindings address an application object, including in standalone workerd.
 */
export const directoryName = "sugabots";
export const admissionHeader = "x-sugabots-admission";
export const eventSocketHeader = "x-sugabots-events";
export const eventPath = new RegExp(
	`^${API_BASE_PATH}/(?:(workspaces|chats)/([a-zA-Z0-9-]+)|me)/events$`,
);
export const streamPingMs = 15_000;
export const streamMaxAgeMs = 30 * 60_000;
export const streamBufferBytes = 4 * 1024 * 1024;
export const clientAddressHeader = "x-sugabots-client-ip";

// Presence and typing publish only live events. Sign-in callbacks and
// verification links can change credentials or profiles even on a GET.
const presence = `${API_BASE_PATH}/notifications/presence`;
const typing = new RegExp(`^${API_BASE_PATH}/chats/[a-f0-9-]+/typing$`, "i");
const signIn = new RegExp(`^${API_BASE_PATH}/+(auth|connectors|connections)/`, "i");

export function needsRecovery(request: Pick<Request, "method" | "url">) {
	switch (request.method) {
		case "HEAD":
		case "OPTIONS":
			return false;
		case "GET": {
			const { pathname } = new URL(request.url);
			// The router also accepts percent-encoded paths. Conservatively
			// arm the guard for these uncommon spellings.
			return signIn.test(pathname) || pathname.includes("%");
		}
		case "POST":
			return !typing.test(new URL(request.url).pathname);
		case "PUT":
			return new URL(request.url).pathname !== presence;
		default:
			return true;
	}
}

export const batchSize = 64;
export const recoveryDelayMs = 30_000;

/** Keep a broken destination out of the way of healthy ones. The
 * pending work stays durable across evictions, even during a long outage.
 */
export function retryAt(failures: number, now: number) {
	return now + recoveryDelayMs * 2 ** Math.min(failures, 7);
}
