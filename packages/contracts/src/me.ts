import { Schema } from "effect";
import { currentUserSchema } from "./api.ts";
import { workspaceSchema } from "./membership.ts";

export const SERVER_ROLES = ["user", "operator"] as const;
export type ServerRole = (typeof SERVER_ROLES)[number];

/** The signed-in user and their workspaces. Existing clients read the user from the `member` key. */
export const meSchema = Schema.Struct({
	user: currentUserSchema,
	serverRole: Schema.Literals(SERVER_ROLES),
	workspaces: Schema.Array(workspaceSchema),
}).pipe(Schema.encodeKeys({ user: "member" }));

export type Me = typeof meSchema.Type;
