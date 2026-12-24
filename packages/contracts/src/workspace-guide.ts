import { Schema } from "effect";
import { uuidSchema } from "./uuid.ts";

/**
 * How many automations are failing in one place the member reaches: a bot's
 * own, named by the bot, or a project's, named by the project.
 */
const failingAutomationsSchema = Schema.Union([
	Schema.Struct({ bot: Schema.String, failing: Schema.Number, link: Schema.String }),
	Schema.Struct({ project: Schema.String, failing: Schema.Number, link: Schema.String }),
]);

/** Only an explicit, approved activity request includes waitingOnYou. */
export const workspaceGuideSchema = Schema.Struct({
	workspaceId: uuidSchema,
	projects: Schema.Array(
		Schema.Struct({
			id: uuidSchema,
			name: Schema.String,
			link: Schema.String,
			description: Schema.NullOr(Schema.String),
		}),
	),
	bots: Schema.Array(
		Schema.Struct({
			id: uuidSchema,
			name: Schema.String,
			handle: Schema.String,
			link: Schema.String,
			description: Schema.NullOr(Schema.String),
		}),
	),
	waitingOnYou: Schema.optional(
		Schema.Struct({
			approvals: Schema.Array(
				Schema.Struct({ bot: Schema.String, tool: Schema.String, link: Schema.String }),
			),
			unreadMentions: Schema.Array(
				Schema.Struct({ from: Schema.String, preview: Schema.String, link: Schema.String }),
			),
			failingAutomations: Schema.Array(failingAutomationsSchema),
		}),
	),
});

export type WorkspaceGuide = typeof workspaceGuideSchema.Type;
