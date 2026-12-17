import { ActionForbidden } from "@sugabots/contracts/errors/proofs";
import { Effect } from "effect";
import type { Principal, UserSession } from "../../principal.ts";

/**
 * A user can follow a stream until their session ends or expires.
 * Bots read chats through their turns.
 */
export const followerOf = (principal: Principal): Effect.Effect<UserSession, ActionForbidden> =>
	principal._tag === "UserSession"
		? Effect.succeed(principal)
		: Effect.fail(new ActionForbidden({ proof: "SignedInUser" }));
