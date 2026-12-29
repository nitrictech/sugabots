import { type UserText, userText } from "@sugabots/errors";
import { and, eq } from "drizzle-orm";
import { Effect, Schema } from "effect";
import { type Database, query, type RunEffect } from "../../../database/database.ts";
import { bot, toolCall, user } from "../../../database/schema.ts";
import { ConnectorCallNotMade } from "../../../providers/connectors/call-not-made.ts";
import {
	BOT_BRANCH_PREFIX,
	type Connected,
	PermissionNotGranted,
	WriteNotStarted,
} from "../../../providers/connectors/github/connected.ts";
import { GitHubRequestFailed } from "../../../providers/connectors/github/github.ts";
import { PushFailed } from "../../../providers/connectors/github/push.ts";
import { type Failed, failed } from "../failed.ts";

export { failed } from "../failed.ts";

/** What every tool of a bot's GitHub connector works with in a turn. */
export type ToolContext = ReturnType<typeof toolContext>;

export function toolContext({
	connected,
	turnId,
	botId,
	run,
}: {
	connected: Connected;
	turnId: string;
	botId: string;
	run: RunEffect<Database>;
}) {
	const repositorySchema = Schema.String.check(
		Schema.isMinLength(1),
		Schema.isMaxLength(255),
	).annotate({
		description: `One of the connector's repositories, as owner/name: ${connected.repositories.join(", ")}`,
	});

	/** Runs `work` on `repository` if it is one of the connector's, telling the bot why not otherwise. */
	const onRepository = async <A>(
		repository: string,
		work: (path: string) => Effect.Effect<A, unknown, Database>,
		abortSignal?: AbortSignal,
	): Promise<A | Failed> => {
		const path = connected.repository(repository);
		if (!path) return notConnectorRepository(connected.repositories);
		return run(
			work(path).pipe(
				Effect.catch((failure) => {
					if (failure instanceof ConnectorCallNotMade) return Effect.fail(failure);
					const unchanged = unchangedFailure(failure);
					if (!unchanged) return Effect.die(failure);
					return Effect.fail(new ConnectorCallNotMade({ cause: failure, reason: unchanged }));
				}),
			),
			{ signal: abortSignal },
		);
	};

	/**
	 * `body` with the {@link attribution} of tool call `toolCallId` under it,
	 * in place of one it already ends with, since a bot changing what it
	 * wrote passes back what it read, signed.
	 */
	const sign = (toolCallId: string, did: string, body: string) =>
		Effect.map(attribution({ botId, turnId, sdkToolCallId: toolCallId }, did), (signature) => {
			const unsigned = body.replace(TRAILING_SIGNATURE, "");
			return unsigned ? `${unsigned}${SIGNATURE_DIVIDER}${signature}` : signature;
		});

	return { connected, turnId, repositorySchema, onRepository, sign };
}

/** Returns a safe message only when the failure is known to leave GitHub unchanged. */
function unchangedFailure(failure: unknown): UserText | undefined {
	if (failure instanceof PermissionNotGranted) return failure.userMessage;
	if (failure instanceof WriteNotStarted) return failure.userMessage;
	if (failure instanceof PushFailed && failure.pushed !== "maybe") return failure.userMessage;
	if (
		failure instanceof GitHubRequestFailed &&
		failure.status !== undefined &&
		failure.status >= 400 &&
		failure.status < 500
	)
		return userText`GitHub refused the request with HTTP ${failure.status}. Check the repository and what was asked, then try again.`;
	return undefined;
}

export function notConnectorRepository(repositories: readonly string[]): Failed {
	return failed(
		repositories.length === 0
			? userText`The GitHub connector has no repositories. Someone who manages the bot or project that holds it adds them from Connectors, beside its chats, then the GitHub connector.`
			: userText`That repository isn't selected for this GitHub connector. Choose one listed in the tool description.`,
	);
}

export const commitSchema = Schema.String.check(
	Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, {
		message: "Give the commit's full hash, from git rev-parse HEAD",
	}),
).annotate({ description: "The full hash of the commit to push, from git rev-parse HEAD" });

export const botBranchSchema = Schema.String.check(
	Schema.isMaxLength(200),
	Schema.isPattern(/^sugabots\/[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/, {
		message: `Name a branch under ${BOT_BRANCH_PREFIX}, such as ${BOT_BRANCH_PREFIX}fix-login`,
	}),
).annotate({
	description: `The branch, which must start with ${BOT_BRANCH_PREFIX}, such as ${BOT_BRANCH_PREFIX}fix-login`,
});

export const positiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0));

export const issueNumberSchema = positiveIntegerSchema.annotate({
	description: "The issue's number",
});

export const issueOrPullRequestNumberSchema = positiveIntegerSchema.annotate({
	description: "The issue's or pull request's number",
});

export const pullRequestNumberSchema = positiveIntegerSchema.annotate({
	description: "The pull request's number",
});

export const commentIdSchema = positiveIntegerSchema.annotate({
	description: "The comment's commentId, from get_issue, get_pull_request or the run's trigger",
});

export const commentBodySchema = Schema.String.check(
	Schema.isMinLength(1),
	Schema.isMaxLength(60_000),
).annotate({ description: "The comment, in Markdown" });

/**
 * The line under what a bot wrote on GitHub, such as a pull request's
 * description: which bot `did` it, and who allowed it.
 */
const attribution = (call: { botId: string; turnId: string; sdkToolCallId: string }, did: string) =>
	Effect.gen(function* () {
		const [opener] = yield* query((db) =>
			db.select({ name: bot.name }).from(bot).where(eq(bot.id, call.botId)),
		);
		const [approver] = yield* query((db) =>
			db
				.select({ name: user.name })
				.from(toolCall)
				.innerJoin(user, eq(user.id, toolCall.decidedById))
				.where(
					and(eq(toolCall.turnId, call.turnId), eq(toolCall.sdkToolCallId, call.sdkToolCallId)),
				)
				.limit(1),
		);
		const actor = opener ? `**${opener.name}**, a bot in Sugabots,` : "A bot in Sugabots";
		return approver ? `${actor} ${did}, which ${approver.name} allowed.` : `${actor} ${did}.`;
	});

/** What divides what a bot wrote from its {@link attribution}. */
const SIGNATURE_DIVIDER = "\n\n---\n";

/** An {@link attribution} at the end of what a bot wrote, as bots read it back from GitHub. */
const TRAILING_SIGNATURE =
	/\n\n---\n(?:\*\*[^\n]*\*\*, a bot in Sugabots,|A bot in Sugabots) [^\n]*\s*$/;
