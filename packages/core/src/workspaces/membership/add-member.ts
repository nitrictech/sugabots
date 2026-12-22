import { handleFromName } from "@sugabots/contracts";
import { eq } from "drizzle-orm";
import { Effect } from "effect";
import { query, transaction } from "../../database/database.ts";
import { memberHandle, membership, user } from "../../database/schema.ts";
import { availableHandle, memberHandleBase } from "../handles.ts";

/** A returning member keeps the handle under which they last participated. */
export const addMember = (values: typeof membership.$inferInsert) =>
	transaction(
		Effect.gen(function* () {
			const { workspaceId, userId } = values;
			const [joined] = yield* query((db) =>
				db
					.insert(membership)
					.values(values)
					.onConflictDoNothing({ target: [membership.workspaceId, membership.userId] })
					.returning({ id: membership.id }),
			);
			if (!joined) return false;
			const [member] = yield* query((db) =>
				db.select({ name: user.name }).from(user).where(eq(user.id, userId)),
			);
			if (!member) return yield* Effect.die(new Error("The member has no account"));
			yield* query((db) =>
				db
					.insert(memberHandle)
					.values({
						workspaceId,
						userId,
						handle: availableHandle(workspaceId, memberHandleBase(handleFromName(member.name))),
					})
					.onConflictDoNothing({ target: [memberHandle.workspaceId, memberHandle.userId] }),
			);
			return true;
		}),
	);
