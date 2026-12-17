/**
 * The errors the projects operations can fail with: `Schema.TaggedError` classes
 * implementing `DomainError`.
 */

import { DisplayName, type DomainError, userText } from "@sugabots/errors";
import { ErrorReporter, Schema } from "effect";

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

/** A public project has only public bots: a private bot joins and leads private projects alone. */
export class BotNotPublic
	extends Schema.TaggedError<BotNotPublic>()("BotNotPublic", {})
	implements DomainError
{
	readonly isRetryable = false;
	override readonly [ErrorReporter.severity] = "Info" as const;
	override get message() {
		return "The bot is not public, and the project is";
	}
	get userMessage() {
		return userText`A private bot can only be in private projects`;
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
 * The project has private bots, so it stays private until each leaves.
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
		return "The project has private bots, so it can't be made public";
	}
	get userMessage() {
		// A list of names members see is itself a name they see.
		const names = DisplayName.fromRecord(LIST.format(this.bots));
		return userText`${names} ${this.bots.length === 1 ? "is a private bot" : "are private bots"}, so this project stays private until they leave it.`;
	}
}

/**
 * The bot leads projects members made, so it stays in them, public, until each
 * has another lead. `projects` names those the member refused sees;
 * `leadsUnseenProjects` says it also leads private ones they aren't in.
 */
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
		return "The bot leads projects members made, so it stays in them until each has another lead";
	}
	get userMessage() {
		if (this.leadsUnseenProjects) {
			if (this.projects.length === 0) {
				return userText`${this.botName} leads private projects you aren't in. Each needs another lead bot first.`;
			}
			const names = DisplayName.fromRecord(this.projects.join(", "));
			return userText`${this.botName} leads ${names} and private projects you aren't in. Each needs another lead bot first.`;
		}
		// A list of names members see is itself a name they see.
		const names = DisplayName.fromRecord(LIST.format(this.projects));
		const them = this.projects.length === 1 ? "it" : "each";
		return userText`${this.botName} leads ${names}. Choose another lead bot for ${them} first.`;
	}
}
