import {
	ConnectorToolsUnavailable,
	GitHubRequestFailed,
} from "@sugabots/contracts/errors/connectors";
import { ApprovalRefused } from "@sugabots/contracts/errors/proofs";
import type { Tool } from "ai";
import { Effect } from "effect";
import type { Database, RunEffect } from "../../../database/database.ts";
import type { ResolvedTargets } from "../../../operations/operation.ts";
import {
	BOT_BRANCH_PREFIX,
	type Connected,
	WriteNotStarted,
} from "../../../providers/connectors/github/connected.ts";
import {
	GITHUB_CONNECTOR_TOOLS,
	type GitHubToolName,
} from "../../../providers/connectors/github/github-tools.ts";
import type { ComputerAtPlace } from "../computer/tools.ts";
import { type OfferedTool, offeredTool } from "../connector-catalog.ts";
import { fetchTool } from "./fetch-tool.ts";
import { issueTools } from "./issue-tools.ts";
import { pullRequestTools } from "./pull-request-tools.ts";
import { pushTool } from "./push-tool.ts";
import { readTools } from "./read-tools.ts";
import { toolContext } from "./shared.ts";

/**
 * The tools of a project's GitHub app, offered like an MCP server's through
 * the catalog of each turn that can use the project's connectors, so the
 * speaking bot's choice for each, and its approvals, apply the same way. Each works on the connector's repositories
 * alone, with a token for its account that the computer never sees.
 */
export function gitHubTools({
	connected,
	turnId,
	botId,
	computer,
	run,
}: {
	connected: Connected;
	turnId: string;
	botId: string;
	/** Undefined when the turn has no computer, so fetches and pushes are refused. */
	computer: ComputerAtPlace | undefined;
	run: RunEffect<Database>;
}): Record<string, OfferedTool> {
	const { connector } = connected;
	const context = toolContext({ connected, turnId, botId, run });
	// Every tool the connector describes, so one described without being built doesn't compile.
	const tools: Record<GitHubToolName, Tool> = {
		...fetchTool(context, computer),
		...pushTool(context, computer),
		...pullRequestTools(context),
		...issueTools(context),
		...readTools(context),
	};
	const offering = {
		connectorId: connector.id,
		handle: connector.handle,
		toolAccess: connector.toolAccess,
		configurationRevision: connector.configurationRevision,
	};
	return Object.fromEntries(
		GITHUB_CONNECTOR_TOOLS.map((described) => {
			const [key, offered] = offeredTool(offering, described, tools[described.name]);
			offered.resolveApprovalTargets = (input) =>
				resolveGitHubTargets(connected, described.name, input, "toolCall");
			if (computer && (described.name === "push_branch" || described.name === "fetch_repository"))
				offered.usesComputer = () => true;
			return [key, offered];
		}),
	);
}

/**
 * What a GitHub tool call would act on, for its approval to be bound to. A
 * repository the connector doesn't list, or a pull request or comment GitHub
 * doesn't have, refuses the approval; GitHub failing to answer leaves it to be
 * tried again.
 */
export function resolveGitHubTargets(
	connected: Connected,
	toolName: string,
	input: Readonly<Record<string, unknown>>,
	during: ConnectorToolsUnavailable["during"],
): Effect.Effect<ResolvedTargets, ApprovalRefused | ConnectorToolsUnavailable> {
	return Effect.gen(function* () {
		const repository =
			typeof input.repository === "string" && connected.repository(input.repository);
		if (!repository) return yield* new ApprovalRefused();
		const targets: Record<string, string> = {
			gitHubRepositoryId: String(connected.repositoryId(repository)),
		};
		if (toolName === "open_pull_request" && input.base === undefined) {
			targets.gitHubBaseBranch = yield* connected.defaultBranch(repository);
		} else if (
			toolName === "review_pull_request" &&
			input.commit === undefined &&
			typeof input.number === "number"
		) {
			targets.gitHubReviewCommit = yield* connected.pullRequestCommit(repository, input.number);
		} else if (toolName === "reply_to_code_comment" && typeof input.commentId === "number") {
			const comment = yield* connected.firstReviewCommentId(repository, input.commentId);
			targets.gitHubReplyCommentId = String(comment);
		}
		return targets;
	}).pipe(
		Effect.mapError((error) =>
			error instanceof ApprovalRefused || isMissingTarget(error)
				? new ApprovalRefused()
				: new ConnectorToolsUnavailable({ during, cause: error }),
		),
	);
}

/** GitHub's answer that the pull request or comment asked about isn't there. */
const isMissingTarget = (error: unknown) => {
	const cause = error instanceof WriteNotStarted ? error.cause : error;
	return cause instanceof GitHubRequestFailed && (cause.status === 404 || cause.status === 422);
};

/** What the model is told of the bot's GitHub connector with the turn. */
export function gitHubNote(connected: Connected, hasComputer: boolean): string {
	const listed = connected.repositories
		.map((repository) => `${repository} (https://github.com/${repository}.git)`)
		.join(", ");
	const { handle, toolAccess } = connected.connector;
	const computer = [];
	if (hasComputer) {
		computer.push(
			"Plain git runs without the connector's sign-in. Other bots using this computer can read the copies you leave there.",
		);
		if (toolAccess.fetch_repository !== "off")
			computer.push("Use fetch_repository to clone or fetch private code.");
		if (toolAccess.push_branch !== "off")
			computer.push(
				`Commit your work, then use ${handle}'s push_branch with the commit's hash and a branch under ${BOT_BRANCH_PREFIX}, then open_pull_request.`,
			);
	} else {
		computer.push("You have no computer to fetch code to or push from in this turn.");
	}
	return `Your GitHub connector ${handle} can use ${listed || "no repositories yet"}. ${computer.join(" ")} Stack a chain of pull requests, each based on the branch of the one below, with create_stack, and put more on top of a stack with add_to_stack. Change a pull request you opened with update_pull_request, or push to its branch again. Answer its reviewers with comment_on_pull_request and reply_to_code_comment. Review others' with review_pull_request. Work on issues with comment_on_issue, open_issue and update_issue, and acknowledge what you were asked with react. When a check fails, read why with list_check_runs and get_job_log.`;
}
