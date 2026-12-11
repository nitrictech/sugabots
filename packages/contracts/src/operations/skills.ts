import { Schema } from "effect";
import { ActionForbidden, ResourceHidden } from "../errors/proofs.ts";
import {
	InvalidSkillFolder,
	SkillBotNameTaken,
	SkillNameTaken,
	SkillStale,
} from "../errors/skills.ts";
import {
	skillBotSchema,
	skillDescriptionSchema,
	skillInstructionsSchema,
	skillNameSchema,
	skillSchema,
	skillSummarySchema,
	skillTextFilesSchema,
	skillVersionNumberSchema,
	skillVersionSchema,
	skillVisibilitySchema,
} from "../skills.ts";
import { uuidSchema } from "../uuid.ts";
import { workspaceIdOrSlugSchema } from "../workspaces.ts";
import { OperationContract } from "./operation.ts";

const botLoop = {
	kind: "heldBack",
	reason: "Skill library tools are reserved for a later bot-loop release.",
} as const;
const refusals = [ResourceHidden, ActionForbidden] as const;
const skillId = { skillId: uuidSchema };
const botId = { botId: uuidSchema };
const content = {
	name: skillNameSchema,
	description: skillDescriptionSchema,
	instructions: skillInstructionsSchema,
	files: Schema.optional(skillTextFilesSchema),
};

export const skillsContracts = {
	"skills.list": OperationContract.make("skills.list", {
		description: "List the skills visible in a workspace.",
		input: Schema.Struct({ workspace: workspaceIdOrSlugSchema }),
		output: Schema.Array(skillSummarySchema),
		errors: refusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/workspaces/:workspace/skills" },
		botLoop,
	}),
	"skills.get": OperationContract.make("skills.get", {
		description: "Read a skill's folder at its current or a specified version.",
		input: Schema.Struct({ ...skillId, version: Schema.optional(skillVersionNumberSchema) }),
		output: skillSchema,
		errors: [ResourceHidden],
		changes: false,
		http: { kind: "offered", method: "GET", path: "/skills/:skillId" },
		botLoop,
	}),
	"skills.create": OperationContract.make("skills.create", {
		description: "Create a skill in the workspace library.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			...content,
			visibility: skillVisibilitySchema,
		}),
		output: skillSummarySchema,
		errors: [...refusals, InvalidSkillFolder, SkillNameTaken],
		changes: true,
		http: { kind: "offered", method: "POST", path: "/workspaces/:workspace/skills", status: 201 },
		botLoop,
	}),
	"skills.update": OperationContract.make("skills.update", {
		description: "Save a new version of a skill and report any visible bots that lost it.",
		input: Schema.Struct({
			...skillId,
			baseVersion: skillVersionNumberSchema,
			changes: Schema.Struct({
				name: Schema.optional(skillNameSchema),
				description: Schema.optional(skillDescriptionSchema),
				instructions: Schema.optional(skillInstructionsSchema),
				files: Schema.optional(skillTextFilesSchema),
				visibility: Schema.optional(skillVisibilitySchema),
			}),
		}),
		output: Schema.Struct({
			skill: Schema.NullOr(skillSummarySchema),
			detachedBots: Schema.Array(skillBotSchema),
		}),
		errors: [...refusals, InvalidSkillFolder, SkillNameTaken, SkillBotNameTaken, SkillStale],
		changes: true,
		http: { kind: "offered", method: "PATCH", path: "/skills/:skillId" },
		botLoop,
	}),
	"skills.history": OperationContract.make("skills.history", {
		description: "List the versions of a skill, newest first.",
		input: Schema.Struct(skillId),
		output: Schema.Array(skillVersionSchema),
		errors: [ResourceHidden],
		changes: false,
		http: { kind: "offered", method: "GET", path: "/skills/:skillId/versions" },
		botLoop,
	}),
	"skills.delete": OperationContract.make("skills.delete", {
		description: "Delete the specified skills together if every deletion is allowed.",
		input: Schema.Struct({
			workspace: workspaceIdOrSlugSchema,
			skillIds: Schema.Array(uuidSchema).check(Schema.isMinLength(1), Schema.isMaxLength(100)),
		}),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/workspaces/:workspace/skills" },
		botLoop,
	}),
	"bots.listSkills": OperationContract.make("bots.listSkills", {
		description: "List the skills visible to the member on this bot.",
		input: Schema.Struct(botId),
		output: Schema.Array(skillSummarySchema),
		errors: refusals,
		changes: false,
		http: { kind: "offered", method: "GET", path: "/bots/:botId/skills" },
		botLoop,
	}),
	"bots.addSkill": OperationContract.make("bots.addSkill", {
		description: "Add a skill from the library to a bot.",
		input: Schema.Struct({ ...botId, ...skillId }),
		output: Schema.Void,
		errors: [...refusals, SkillBotNameTaken],
		changes: true,
		http: { kind: "offered", method: "PUT", path: "/bots/:botId/skills/:skillId" },
		botLoop,
	}),
	"bots.removeSkill": OperationContract.make("bots.removeSkill", {
		description: "Remove a skill from a bot.",
		input: Schema.Struct({ ...botId, ...skillId }),
		output: Schema.Void,
		errors: refusals,
		changes: true,
		http: { kind: "offered", method: "DELETE", path: "/bots/:botId/skills/:skillId" },
		botLoop,
	}),
};
