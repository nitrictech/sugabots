import { Schema } from "effect";
import { currentUserSchema } from "./api.ts";
import { workspaceSchema } from "./membership.ts";

/** The signed-in user and their workspaces. Existing clients read the user from the `member` key. */
export const meSchema = Schema.Struct({
	user: currentUserSchema,
	workspaces: Schema.Array(workspaceSchema),
}).pipe(Schema.encodeKeys({ user: "member" }));

export type Me = typeof meSchema.Type;
