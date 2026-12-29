/**
 * The errors the projects operations can fail with: `Schema.TaggedError` classes
 * implementing `DomainError`.
 */

import { DisplayName, type DomainError, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";

export class ProjectLinkNotSent
	extends Schema.TaggedError<ProjectLinkNotSent>()("ProjectLinkNotSent", {})
	implements DomainError
{
	readonly isRetryable = true;
	override readonly [ErrorReporter.severity] = "Warn" as const;
	override get message() {
		return "The email provider couldn't send the project listing link";
	}
	get userMessage() {
		return userText`Couldn't send the project link. Try again shortly.`;
	}
}

export class DirectChatAccessChanged
	extends Schema.TaggedError<DirectChatAccessChanged>()("DirectChatAccessChanged", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The bot or its project access changed while the member was choosing settings";
	}
	get userMessage() {
		return userText`The bot or your settings changed. Reopen Project access to review your choices.`;
	}
}

/** No address can be derived from the name a project was given. */
export class UnusableProjectName
	extends Schema.TaggedError<UnusableProjectName>()("UnusableProjectName", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "No project address can be derived from the name given";
	}
	get userMessage() {
		return userText`That name can't be a project's address. Choose another.`;
	}
}

/** The slug is taken by another project in this workspace. */
export class ProjectSlugTaken
	extends Schema.TaggedError<ProjectSlugTaken>()("ProjectSlugTaken", { slug: Schema.String })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `A project with the slug "${this.slug}" already exists in this workspace`;
	}
	get userMessage() {
		return userText`A project with that address already exists in this workspace`;
	}
}

/** A project update that names nothing to change. */
export class EmptyProjectUpdate
	extends Schema.TaggedError<EmptyProjectUpdate>()("EmptyProjectUpdate", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The project update names nothing to change";
	}
	get userMessage() {
		return userText`Nothing to change`;
	}
}

/**
 * The project was deleted before the write reached it, or is a bot's default
 * project, which is made and deleted with its bot and has no settings of its own.
 */
export class ProjectGone
	extends Schema.TaggedError<ProjectGone>()("ProjectGone", { projectId: Schema.String })
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return `No project members made with the id "${this.projectId}"`;
	}
	get userMessage() {
		return userText`No such project`;
	}
}

/** Leaving, removal or demotion would leave a project without a Manager. */
export class LastProjectManager
	extends Schema.TaggedError<LastProjectManager>()("LastProjectManager", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The last Manager must stay on the project";
	}
	get userMessage() {
		return userText`Choose another Manager first. Every project needs at least one Manager.`;
	}
}

/** A legacy workspace Viewer may not hold a Manager role. */
export class ProjectManagerIneligible
	extends Schema.TaggedError<ProjectManagerIneligible>()("ProjectManagerIneligible", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "A workspace Viewer cannot manage projects";
	}
	get userMessage() {
		return userText`A workspace Viewer can’t be a project Manager. Change one of these roles first.`;
	}
}

/** Only a member in the project's workspace can be added to it. */
export class NotInWorkspace
	extends Schema.TaggedError<NotInWorkspace>()("NotInWorkspace", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The member to add is not in the project's workspace";
	}
	get userMessage() {
		return userText`That member isn't in this workspace`;
	}
}

/** There is no project membership to change or remove. */
export class NotInProject
	extends Schema.TaggedError<NotInProject>()("NotInProject", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The member is not in the project";
	}
	get userMessage() {
		return userText`That member isn't in this project`;
	}
}

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** Existing restricted bots stay in their projects until migration. */
export class BotNotPublic
	extends Schema.TaggedError<BotNotPublic>()("BotNotPublic", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "Only Shared bots can be added to projects";
	}
	get userMessage() {
		return userText`Only Shared bots can be added to projects`;
	}
}

/** A personal bot is its creator's alone, so it is in no project but its own default project. */
export class PersonalBotInProject
	extends Schema.TaggedError<PersonalBotInProject>()("PersonalBotInProject", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The bot is personal, or not a bot of the project's workspace";
	}
	get userMessage() {
		return userText`A personal bot can't be added to a project`;
	}
}

/**
 * Existing restricted bots prevent making a project Public.
 * `bots` names them, as the project's members see them in it.
 */
export class ProjectHasPrivateBots
	extends Schema.TaggedError<ProjectHasPrivateBots>()("ProjectHasPrivateBots", {
		bots: Schema.Array(DisplayName.schema),
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The project still has restricted bots";
	}
	get userMessage() {
		// A list of names members see is itself a name they see.
		const names = DisplayName.fromRecord(LIST.format(this.bots));
		return userText`Remove ${names} before making this project Public.`;
	}
}

/** Removing the default with other bots still listed requires a choice. Keep the wire fields. */
export class LeadsProjects
	extends Schema.TaggedError<LeadsProjects>()("LeadsProjects", {
		botName: DisplayName.schema,
		projects: Schema.Array(DisplayName.schema),
		leadsUnseenProjects: Schema.Boolean,
	})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "Another bot must be chosen as the project default first";
	}
	get userMessage() {
		return userText`Choose another default bot before removing ${this.botName}.`;
	}
}
