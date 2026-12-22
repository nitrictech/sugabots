import { API_BASE_PATH } from "@sugabots/contracts/http/base-path";
import {
	CONNECTOR_OAUTH_REDIRECT_PATH,
	CONNECTOR_SIGN_IN_CALLBACK_PATH,
} from "@sugabots/contracts/http/connector-paths";
import * as FindMyWay from "effect/http/FindMyWay";

/**
 * External webhook senders, GitHub apps and OAuth clients keep the addresses
 * they were set up with. Resolve each path to the handler that serves it now.
 *
 * A trigger's id never changed, and an address under `/hooks/routines/` has
 * always held a trigger's id, so both old trigger paths reach the same one.
 */
const RENAMED_PATH_PREFIXES: ReadonlyArray<readonly [before: `/${string}`, now: string]> = [
	["/hooks/triggers/", "/webhooks/triggers/"],
	["/hooks/routines/", "/webhooks/triggers/"],
	["/hooks/connections/", "/webhooks/connectors/"],
	["/connections/github/made", "/connectors/github/made"],
	["/connections/github/installed", "/connectors/github/installed"],
	[CONNECTOR_OAUTH_REDIRECT_PATH, CONNECTOR_SIGN_IN_CALLBACK_PATH],
].map(([before, now]) => [`${API_BASE_PATH}${before}`, `${API_BASE_PATH}${now}`] as const);

/** A router over the old paths, configured as the app's, finding the path that replaced each. */
export function renamedPaths(
	config: Partial<FindMyWay.RouterConfig> = {},
): FindMyWay.Router<string> {
	const router = FindMyWay.make<string>(config);
	for (const [before, now] of RENAMED_PATH_PREFIXES) {
		router.all(before.endsWith("/") ? `${before}*` : before, now);
	}
	return router;
}

/** Use the identical spelling and query at the gateway and at the server. */
export function renamedTarget(router: FindMyWay.Router<string>, method: string, target: string) {
	const renamed = router.find(method, target);
	if (!renamed) return;
	const rest = renamed.params["*"];
	const query = target.includes("?") ? target.slice(target.indexOf("?")) : "";
	return `${renamed.handler}${rest === undefined ? "" : encodeURI(rest)}${query}`;
}
