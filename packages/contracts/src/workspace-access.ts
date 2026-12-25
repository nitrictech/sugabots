import { Schema } from "effect";
import { namedMemberSchema } from "./api.ts";
import { botSchema } from "./bots.ts";
import { projectRoleSchema, projectSchema } from "./projects.ts";
import { uuidSchema } from "./uuid.ts";

/** Workspace Settings never returns a project or bot that can be opened as ordinary work. */
const metadata = {
	id: uuidSchema,
	name: Schema.String,
};

const projectAccessSchema = Schema.Struct({
	...metadata,
	slug: Schema.String,
	visibility: projectSchema.fields.visibility,
	defaultBotId: Schema.NullOr(uuidSchema),
	botIds: Schema.Array(uuidSchema),
	members: Schema.Array(Schema.Struct({ membershipId: uuidSchema, role: projectRoleSchema })),
});
export type ProjectAccess = typeof projectAccessSchema.Type;

const botMetadata = {
	...metadata,
	handle: botSchema.fields.handle,
	createdBy: Schema.NullOr(namedMemberSchema),
	model: Schema.NullOr(Schema.String),
	disabledToolCount: Schema.Int,
};
const botAccessSchema = Schema.Union([
	Schema.Struct({
		...botMetadata,
		visibility: Schema.Literal("public"),
		managerMembershipIds: Schema.Array(uuidSchema),
	}),
	Schema.Struct({
		...botMetadata,
		visibility: Schema.Literal("private"),
		memberMembershipIds: Schema.Array(uuidSchema),
	}),
	Schema.Struct({ ...botMetadata, visibility: Schema.Literals(["personal", "draft"]) }),
]);
export type BotAccess = typeof botAccessSchema.Type;

export const workspaceAccessListSchema = Schema.Struct({
	projects: Schema.Array(projectAccessSchema),
	bots: Schema.Array(botAccessSchema),
});
export type WorkspaceAccessList = typeof workspaceAccessListSchema.Type;

/** Adding a Contributor can't demote a Manager. Changing a role can't restore a removed membership. */
export const accessChangeSchema = Schema.Union([
	Schema.Struct({ kind: Schema.Literals(["addMember", "removeMember"]), projectId: uuidSchema }),
	Schema.Struct({
		kind: Schema.Literal("changeRole"),
		projectId: uuidSchema,
		role: projectRoleSchema,
	}),
	Schema.Struct({ kind: Schema.Literals(["addManager", "removeManager"]), botId: uuidSchema }),
]);
export type AccessChange = typeof accessChangeSchema.Type;
