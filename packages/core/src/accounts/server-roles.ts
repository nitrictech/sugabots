import type { ServerRole } from "@sugabots/contracts";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { defaultAc, userAc } from "better-auth/plugins/admin/access";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { query, transaction } from "../database/database.ts";
import { session, user } from "../database/schema.ts";

/** For Better Auth Admin. The Operator proof allows the same actions and no others. */
export const serverRoles = {
	user: userAc,
	operator: defaultAc.newRole({ user: ["get", "ban"], session: ["revoke"] }),
};

/** Deleting session rows also ends their streams, live documents and desktop viewers. */
export const signOutEverywhere = (userId: string) =>
	query((db) => db.delete(session).where(eq(session.userId, userId))).pipe(Effect.asVoid);

/**
 * Only the installation owner's command calls this. A session opened before
 * the change must neither gain nor keep Operator permissions.
 */
export const setServerRole = (userId: string, role: ServerRole) =>
	transaction(
		Effect.gen(function* () {
			const [existing] = yield* query((db) =>
				db.select({ role: user.role }).from(user).where(eq(user.id, userId)).for("update"),
			);
			if (!existing) return yield* new ResourceHidden({ resource: "user" });
			if (existing.role === role) return;
			yield* query((db) => db.update(user).set({ role }).where(eq(user.id, userId)));
			yield* signOutEverywhere(userId);
		}),
	);
