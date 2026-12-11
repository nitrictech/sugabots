import { Schema } from "effect";
import { namedMemberSchema } from "./api.ts";
import { isoTimestampSchema } from "./timestamps.ts";
import { uuidSchema } from "./uuid.ts";

export const MAX_SKILL_MARKDOWN_CHARACTERS = 100_000;
export const MAX_SKILL_BYTES = 1024 * 1024;
export const MAX_SKILL_FILES = 50;

export const skillVisibilitySchema = Schema.Literals(["public", "private"]);
export type SkillVisibility = typeof skillVisibilitySchema.Type;

export const skillNameSchema = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(64),
	Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
);

export const skillDescriptionSchema = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(1024),
	Schema.makeFilter((text) => !text.includes("\0") && text.isWellFormed()),
);

export const skillInstructionsSchema = Schema.String.check(
	Schema.isMaxLength(MAX_SKILL_MARKDOWN_CHARACTERS),
);

const textExtensions: ReadonlySet<string> = new Set([
	"md",
	"markdown",
	"txt",
	"json",
	"yaml",
	"yml",
	"csv",
	"tsv",
	"xml",
	"html",
	"htm",
	"css",
	"toml",
	"ini",
	"rst",
]);

/** Classifies a skill file by extension and, when supplied, decoded UTF-8 content. */
export function classifySkillFile(path: string, content?: string): "text" | "dropped" {
	const filename = path.slice(path.lastIndexOf("/") + 1);
	const extension = /\.([^.]+)$/.exec(filename)?.[1]?.toLowerCase();
	if (!extension || !textExtensions.has(extension)) return "dropped";
	if (
		content !== undefined &&
		(!content.isWellFormed() ||
			// biome-ignore lint/suspicious/noControlCharactersInRegex: Binary data may decode to non-text control characters.
			/^(?:\uFEFF)?#!|[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD]/u.test(content))
	) {
		return "dropped";
	}
	return "text";
}

export const skillTextFileSchema = Schema.Struct({
	path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512)),
	content: Schema.String.check(Schema.isMaxLength(MAX_SKILL_BYTES)),
});

export const skillTextFilesSchema = Schema.Array(skillTextFileSchema).check(
	Schema.isMaxLength(MAX_SKILL_FILES - 1),
);

export const skillFolderSchema = Schema.Struct({
	skillMd: skillInstructionsSchema,
	files: skillTextFilesSchema,
});

export const skillVersionNumberSchema = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export const skillVersionSchema = Schema.Struct({
	number: skillVersionNumberSchema,
	name: skillNameSchema,
	description: skillDescriptionSchema,
	author: Schema.NullOr(namedMemberSchema),
	createdAt: isoTimestampSchema,
});

export const skillBotSchema = Schema.Struct({ id: uuidSchema, name: Schema.String });
export type SkillBot = typeof skillBotSchema.Type;

export const skillSummarySchema = Schema.Struct({
	id: uuidSchema,
	name: skillNameSchema,
	description: skillDescriptionSchema,
	visibility: skillVisibilitySchema,
	createdBy: Schema.NullOr(namedMemberSchema),
	lastEditedBy: Schema.NullOr(namedMemberSchema),
	updatedAt: isoTimestampSchema,
	version: skillVersionNumberSchema,
	usedBy: Schema.Struct({ bots: Schema.Array(skillBotSchema), count: Schema.Int }),
	permissions: Schema.Struct({ edit: Schema.Boolean, delete: Schema.Boolean }),
});

export const skillSchema = Schema.Struct({
	...skillSummarySchema.fields,
	folder: skillFolderSchema,
	shownVersion: skillVersionSchema,
});

export type Skill = typeof skillSchema.Type;
export type SkillSummary = typeof skillSummarySchema.Type;
export type SkillFolder = typeof skillFolderSchema.Type;
export type SkillVersion = typeof skillVersionSchema.Type;
