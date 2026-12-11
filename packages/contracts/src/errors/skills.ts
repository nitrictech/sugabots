import { DisplayName, type DomainError, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";

export class SkillNameTaken
	extends Schema.TaggedError<SkillNameTaken>()("SkillNameTaken", { skillName: Schema.String })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`A skill named ${DisplayName.fromRecord(this.skillName)} already exists. Choose another name.`;
	}
}

export class SkillBotNameTaken
	extends Schema.TaggedError<SkillBotNameTaken>()("SkillBotNameTaken", { skillName: Schema.String })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`A bot already uses a skill named ${DisplayName.fromRecord(this.skillName)}. Choose another name or remove that skill from the bot.`;
	}
}

export class SkillStale
	extends Schema.TaggedError<SkillStale>()("SkillStale", { currentVersion: Schema.Int })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return userText`The skill is at version ${this.currentVersion} now. Reload it before saving your changes.`;
	}
}

export class InvalidSkillFolder
	extends Schema.TaggedError<InvalidSkillFolder>()("InvalidSkillFolder", {
		reason: Schema.Literals(["path", "text", "size"]),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	get userMessage() {
		return folderRefusals[this.reason];
	}
}

const folderRefusals = {
	path: userText`Skill files must have distinct paths inside the folder. SKILL.md is reserved.`,
	text: userText`Skill files must be text. Remove any scripts or binary files.`,
	size: userText`The skill folder exceeds its size limit.`,
};
