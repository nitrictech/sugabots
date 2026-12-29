import { Schema } from "effect";
import { emailSchema } from "../email.ts";
import { ActionForbidden, ResourceHidden } from "../errors/proofs.ts";
import { SERVER_ROLES } from "../me.ts";
import { uuidSchema } from "../uuid.ts";
import { OperationContract } from "./operation.ts";

const operatorsOnly = {
	kind: "heldBack",
	reason: "Only a signed-in Operator can manage users on this server.",
} as const;

/** Only the fields an Operator needs to identify a user and see their status. */
const serverUser = Schema.Struct({
	id: uuidSchema,
	name: Schema.String,
	email: emailSchema,
	serverRole: Schema.Literals(SERVER_ROLES),
	suspended: Schema.Boolean,
});

export type ServerUser = typeof serverUser.Type;

export const serverUsersContracts = {
	"serverUsers.find": OperationContract.make("serverUsers.find", {
		description: "Find one server user by their email address or user ID.",
		input: Schema.Struct({ emailOrId: Schema.Union([emailSchema, uuidSchema]) }),
		output: Schema.NullOr(serverUser),
		errors: [ActionForbidden],
		changes: false,
		// Keep email addresses out of URLs and request logs.
		http: { kind: "offered", method: "POST", path: "/server/users/find" },
		botLoop: operatorsOnly,
	}),
	"serverUsers.signOut": OperationContract.make("serverUsers.signOut", {
		description: "Sign another user out of all sessions on this server.",
		input: Schema.Struct({ userId: uuidSchema }),
		output: Schema.Void,
		errors: [ActionForbidden],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/server/users/sign-out" },
		botLoop: operatorsOnly,
	}),
	"serverUsers.setSuspended": OperationContract.make("serverUsers.setSuspended", {
		description: "Suspend another user and end all their sessions, or reinstate them.",
		input: Schema.Struct({ userId: uuidSchema, suspended: Schema.Boolean }),
		output: Schema.Void,
		errors: [ActionForbidden, ResourceHidden],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/server/users/suspension" },
		botLoop: operatorsOnly,
	}),
};
