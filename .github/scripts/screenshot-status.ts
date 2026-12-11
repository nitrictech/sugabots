// The comparison records what changed independently of approvals. Both the comparison
// and each subsequent review apply the current reviews to that same result.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	ScreenshotComparison,
	StoryName,
} from "../../packages/web/.storybook/screenshot-outcomes.ts";

/** The path in .github/CODEOWNERS whose owners approve changed screenshots. */
const DESIGN_SYSTEM_PATH = "/packages/web/src/ui/primitives/";
const CODEOWNERS_FILE = resolve(import.meta.dirname, "..", "CODEOWNERS");

/** The status name to require in the main branch's ruleset. */
const STATUS_CONTEXT = "Screenshots";

/** Starts the comment, so the next comparison finds and updates it rather than adding another. */
const COMMENT_MARKER = "<!-- story-screenshots -->";

/** How many lines a list in the comment has before it points to the report for the rest. */
const LISTED_LINES = 25;

/** What became of the comparison of a pull request's stories with its base's. */
type Outcome =
	| { kind: "compared"; comparison: ScreenshotComparison }
	/** The base commit has no screenshot support, so there was nothing to compare with. */
	| { kind: "not compared" }
	/** The base couldn't be drawn, or the comparison stopped before writing what it found. */
	| { kind: "unfinished" };

type Status = { state: "success" | "failure"; description: string };
type ComparisonResult = Status | { state: "needs approval"; description: string };

/** A pull request review, as GitHub's API lists them: oldest first. */
interface Review {
	user: { login: string } | null;
	state: string;
}

/** The pull request in the event a workflow runs for, `pull_request` or `pull_request_review`. */
interface PullRequest {
	number: number;
	head: { sha: string };
	base: { sha: string; ref: string };
}

function comparisonResult(outcome: Outcome): ComparisonResult {
	if (outcome.kind === "not compared") {
		return { state: "success", description: "Not compared: the base takes no story screenshots." };
	}
	if (outcome.kind === "unfinished") {
		return { state: "failure", description: "The comparison didn't finish. See the run." };
	}
	const { comparison } = outcome;
	if (!comparison.passed || comparison.failedStories.length > 0)
		return { state: "failure", description: incompleteComparison(comparison) };
	if (differenceCount(comparison) === 0) {
		if (comparison.unchanged === 0 && comparison.skipped.length === 0)
			return {
				state: "failure",
				description: "No covered story was captured or explicitly skipped.",
			};
		return { state: "success", description: "No screenshot differs from the base." };
	}
	return {
		state: "needs approval",
		description: `${comparison.changed.length} changed, ${comparison.added.length} new, ${comparison.removed.length} removed`,
	};
}

function approvalStatus(
	counts: string,
	codeOwners: readonly string[],
	reviews: readonly Review[],
): Status {
	if (codeOwners.length === 0) {
		return {
			state: "failure",
			description: `${counts}. No code owner is listed for the design system in .github/CODEOWNERS.`,
		};
	}
	const approver = latestApprover(codeOwners, reviews);
	return approver === undefined
		? { state: "failure", description: `${counts}. Needs a code owner's approval.` }
		: { state: "success", description: `${counts}. Approved by ${approver}.` };
}

/**
 * The code owner whose latest review approves, if any. A review that only comments leaves an
 * earlier one standing; one asking for changes, or a dismissal, withdraws it. Logins are matched
 * without regard to case, as GitHub's are.
 */
function latestApprover(
	codeOwners: readonly string[],
	reviews: readonly Review[],
): string | undefined {
	const owners = new Map(codeOwners.map((login) => [login.toLowerCase(), login]));
	const latestStates = new Map<string, string>();
	for (const { user, state } of reviews) {
		const owner = user && owners.get(user.login.toLowerCase());
		if (owner && state !== "COMMENTED" && state !== "PENDING") latestStates.set(owner, state);
	}
	return [...latestStates].find(([, state]) => state === "APPROVED")?.[0];
}

/**
 * The users who own {@link DESIGN_SYSTEM_PATH} in a CODEOWNERS file, without their `@`. Only the
 * line for exactly that path counts, the last if there are several, as GitHub takes the last
 * match. Teams aren't matched with a review's author, so they're left out.
 */
export function designSystemOwners(codeowners: string): string[] {
	const owners = codeowners
		.split("\n")
		.map((line) => line.replace(/#.*/, "").trim().split(/\s+/))
		.findLast(([path]) => path === DESIGN_SYSTEM_PATH)
		?.slice(1);
	return (owners ?? [])
		.filter((owner) => owner.startsWith("@") && !owner.includes("/"))
		.map((owner) => owner.slice(1));
}

function differenceCount({ changed, added, removed }: ScreenshotComparison): number {
	return changed.length + added.length + removed.length;
}

/** Why a comparison that didn't pass is partial. */
function incompleteComparison({ failedStories }: ScreenshotComparison): string {
	const failed = failedStories.length;
	if (failed === 0) return "The comparison run failed, so not every story was compared.";
	return `${failed} ${failed === 1 ? "story has" : "stories have"} failed tests or incomplete screenshots.`;
}

/** The job summary, which the comment repeats: the counts and what differs, in Markdown. */
function describeOutcome(
	outcome: Outcome,
	baseSha: string,
	runUrl: string,
	reportUrl: string | undefined,
): string {
	const lines = ["### Story screenshots", ""];
	const base = `the base, \`${baseSha.slice(0, 7)}\``;
	if (outcome.kind === "not compared") {
		lines.push(
			`${capitalize(base)}, takes no story screenshots, so nothing was compared and the **${STATUS_CONTEXT}** check passes.`,
		);
		return lines.join("\n");
	}
	if (outcome.kind === "unfinished") {
		lines.push(
			`The comparison didn't finish, so the **${STATUS_CONTEXT}** check fails. See [the run](${runUrl}).`,
		);
		return lines.join("\n");
	}
	const { comparison } = outcome;
	if (!comparison.passed) {
		const failed = comparison.failedStories.map((story) => `${story.title}: ${story.story}`);
		lines.push(
			"> [!WARNING]",
			`> ${incompleteComparison(comparison)}${failed.length > 0 ? ` ${failed.join("; ")}.` : ""} See [the run](${runUrl}).`,
			"",
		);
	}
	const skipped = `${comparison.skipped.length} ${comparison.skipped.length === 1 ? "story" : "stories"} skipped`;
	if (differenceCount(comparison) === 0) {
		if (comparison.passed)
			lines.push(
				`No screenshot differs from ${base}: ${comparison.unchanged} unchanged, ${skipped}.`,
			);
		return lines.join("\n");
	}
	const report = reportUrl
		? `[Open the report](${reportUrl}) to see each beside the base's.`
		: `The report is with [the run](${runUrl}).`;
	lines.push(
		`Compared with ${base}: **${comparison.changed.length} changed, ${comparison.added.length} new and ${comparison.removed.length} removed** screenshots, ${comparison.unchanged} unchanged, ${skipped}. ${report}`,
	);
	if (comparison.changed.length > 0)
		lines.push("", "**Changed**", "", ...storyList(comparison.changed));
	if (comparison.added.length > 0) lines.push("", "**New**", "", ...storyList(comparison.added));
	if (comparison.removed.length > 0) {
		const names = comparison.removed.map(({ name }) => `- \`${name}\``);
		lines.push("", "**Removed**", "", ...capped(names, "screenshots"));
	}
	if (comparison.passed) {
		lines.push(
			"",
			`The **${STATUS_CONTEXT}** check passes once a code owner of the design system approves the pull request.`,
		);
	}
	return lines.join("\n");
}

/** Each title's stories, with the themes of each: "Outline (dark, light)". */
function storyList(screenshots: readonly (StoryName & { theme: string })[]): string[] {
	const titles = new Map<string, Map<string, string[]>>();
	for (const { title, story, theme } of screenshots) {
		const stories = titles.get(title) ?? new Map<string, string[]>();
		stories.set(story, [...(stories.get(story) ?? []), theme]);
		titles.set(title, stories);
	}
	const lines = [...titles]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([title, stories]) => {
			const named = [...stories].map(([story, themes]) => `${story} (${themes.join(", ")})`);
			return `- ${title}: ${named.join("; ")}`;
		});
	return capped(lines, "titles");
}

function capped(lines: readonly string[], what: string): string[] {
	if (lines.length <= LISTED_LINES) return [...lines];
	return [
		...lines.slice(0, LISTED_LINES),
		`- and ${lines.length - LISTED_LINES} more ${what}, in the report`,
	];
}

function capitalize(text: string): string {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

function resultFile(): string {
	return resolve(environment("RUNNER_TEMP"), "screenshot-result.json");
}

function sameComparison(left: PullRequest, right: PullRequest): boolean {
	return (
		left.number === right.number &&
		left.head.sha === right.head.sha &&
		left.base.sha === right.base.sha &&
		left.base.ref === right.base.ref
	);
}

function readOutcome(): Outcome {
	if (process.env.BASE_HAS_SCREENSHOTS === "false") return { kind: "not compared" };
	const file = environment("COMPARISON");
	if (!existsSync(file)) return { kind: "unfinished" };
	return { kind: "compared", comparison: JSON.parse(readFileSync(file, "utf8")) };
}

async function reportComparison(pullRequest: PullRequest): Promise<void> {
	const outcome = readOutcome();
	const runUrl = environment("RUN_URL");
	const summary = describeOutcome(outcome, pullRequest.base.sha, runUrl, process.env.REPORT_URL);
	// A pull request from a fork, or Dependabot's, gets a token that can't comment or set statuses.
	if (environment("CAN_WRITE") !== "true") {
		appendFileSync(
			environment("GITHUB_STEP_SUMMARY"),
			`${summary}\n\n> [!WARNING]\n> This pull request comes from a fork or Dependabot, so this run's token can't set the **${STATUS_CONTEXT}** status, and the check can't pass here. A maintainer has to run the comparison from a branch in this repository.\n`,
		);
		return;
	}
	appendFileSync(environment("GITHUB_STEP_SUMMARY"), `${summary}\n`);
	const differs = outcome.kind === "compared" && differenceCount(outcome.comparison) > 0;
	await updateComment(
		pullRequest,
		`${COMMENT_MARKER}\n${summary}\n\n<sub>For ${pullRequest.head.sha.slice(0, 7)}, from [this run](${runUrl}).</sub>`,
		differs,
	);
	const { number, head, base } = pullRequest;
	writeFileSync(
		resultFile(),
		JSON.stringify({
			number,
			head: { sha: head.sha },
			base: { ref: base.ref, sha: base.sha },
			result: comparisonResult(outcome),
		}),
	);
}

interface Run {
	id: number;
	path: string;
	status: string;
	conclusion: string | null;
	pull_requests: PullRequest[];
}

async function findComparisonRun(pullRequest: PullRequest): Promise<void> {
	const response = await github(
		"GET",
		`actions/runs?event=pull_request&head_sha=${pullRequest.head.sha}&per_page=100`,
	);
	const { workflow_runs } = (await response.json()) as { workflow_runs: Run[] };
	const run = workflow_runs.find(
		(entry) =>
			entry.path === ".github/workflows/screenshot-comparison.yml" &&
			entry.conclusion !== "skipped" &&
			entry.pull_requests.some((pr) => sameComparison(pr, pullRequest)),
	);
	if (!run || (run.status === "completed" && run.conclusion !== "success")) return;
	appendFileSync(
		environment("GITHUB_OUTPUT"),
		`id=${run.id}\nrunning=${run.status !== "completed"}\n`,
	);
}

async function currentStatus(pullRequest: PullRequest): Promise<Status> {
	const saved: PullRequest & { result: ComparisonResult } = JSON.parse(
		readFileSync(resultFile(), "utf8"),
	);
	if (!sameComparison(saved, pullRequest))
		throw new Error("The comparison belongs to a different pull request, head or base.");
	const { result } = saved;
	if (typeof result.description !== "string") throw new Error("Missing comparison description.");
	switch (result.state) {
		case "success":
		case "failure":
			return result;
		case "needs approval":
			return approvalStatus(result.description, readCodeOwners(), await readReviews(pullRequest));
		default:
			throw new Error("Unknown comparison result.");
	}
}

// A run may still be cleaning up after posting a green status. Only a pending
// status from that run lets a review defer to the comparison on a failed download.
async function comparisonPending(pullRequest: PullRequest): Promise<boolean> {
	if (process.env.COMPARISON_RUNNING !== "true") return false;
	const response = await github("GET", `commits/${pullRequest.head.sha}/status`);
	const { statuses } = (await response.json()) as {
		statuses: { context: string; state: string; target_url: string }[];
	};
	const current = statuses.find(({ context }) => context === STATUS_CONTEXT);
	return current?.state === "pending" && current.target_url === environment("RUN_URL");
}

async function publishStatus(pullRequest: PullRequest): Promise<void> {
	let status: Status;
	try {
		if (process.env.RESULT_AVAILABLE !== "true") {
			if (await comparisonPending(pullRequest)) return;
			throw new Error("No comparison result available.");
		}
		status = await currentStatus(pullRequest);
		// Retargeting keeps the same head SHA. A late review for the old branch
		// mustn't overwrite the new comparison's pending status.
		const response = await github("GET", `pulls/${pullRequest.number}`);
		const latest = (await response.json()) as PullRequest;
		if (latest.head.sha !== pullRequest.head.sha || latest.base.ref !== pullRequest.base.ref)
			return;
	} catch (error) {
		await setStatus(pullRequest, {
			state: "failure",
			description:
				"Couldn't verify the comparison for this pull request and base. Run the comparison again.",
		});
		throw error;
	}
	await setStatus(pullRequest, status);
}

function readCodeOwners(): string[] {
	return existsSync(CODEOWNERS_FILE)
		? designSystemOwners(readFileSync(CODEOWNERS_FILE, "utf8"))
		: [];
}

function readReviews(pullRequest: PullRequest): Promise<Review[]> {
	return githubPages<Review>(`pulls/${pullRequest.number}/reviews`);
}

/** Updates the earlier comment, or adds one when screenshots differ: one comment at most. */
async function updateComment(
	pullRequest: PullRequest,
	body: string,
	differs: boolean,
): Promise<void> {
	const comments = await githubPages<{ id: number; body?: string }>(
		`issues/${pullRequest.number}/comments`,
	);
	const existing = comments.find((comment) => comment.body?.startsWith(COMMENT_MARKER));
	if (existing) {
		await github("PATCH", `issues/comments/${existing.id}`, { body });
	} else if (differs) {
		await github("POST", `issues/${pullRequest.number}/comments`, { body });
	}
}

async function setStatus(pullRequest: PullRequest, status: Status): Promise<void> {
	await github("POST", `statuses/${pullRequest.head.sha}`, {
		context: STATUS_CONTEXT,
		state: status.state,
		// GitHub keeps at most 140 characters.
		description: status.description.slice(0, 140),
		target_url: environment("RUN_URL"),
	});
	console.log(`${STATUS_CONTEXT}: ${status.state}. ${status.description}`);
}

/** Calls GitHub's API at a path in this repository, such as `statuses/<sha>`, or at a full URL. */
async function github(method: string, path: string, body?: unknown): Promise<Response> {
	const url = /^https?:\/\//.test(path)
		? path
		: `${environment("GITHUB_API_URL")}/repos/${environment("GITHUB_REPOSITORY")}/${path}`;
	const response = await fetch(url, {
		method,
		headers: {
			accept: "application/vnd.github+json",
			authorization: `Bearer ${environment("GITHUB_TOKEN")}`,
			"x-github-api-version": "2022-11-28",
		},
		body: body === undefined ? undefined : JSON.stringify(body),
	});
	if (!response.ok) {
		throw new Error(
			`GitHub answered ${method} ${url} with ${response.status}: ${await response.text()}`,
		);
	}
	return response;
}

/** Every item of a list GitHub's API gives a page at a time, following each page's next link. */
async function githubPages<Item>(path: string): Promise<Item[]> {
	const items: Item[] = [];
	let next: string | undefined = `${path}?per_page=100`;
	while (next !== undefined) {
		const response = await github("GET", next);
		items.push(...((await response.json()) as Item[]));
		next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
	}
	return items;
}

function environment(name: string): string {
	const value = process.env[name];
	if (value === undefined || value === "") throw new Error(`${name} isn't set.`);
	return value;
}

if (import.meta.main) {
	const event = JSON.parse(readFileSync(environment("GITHUB_EVENT_PATH"), "utf8"));
	const pullRequest: PullRequest = event.pull_request;
	const command = process.argv[2];
	if (command === "compared") await reportComparison(pullRequest);
	else if (command === "find-run") await findComparisonRun(pullRequest);
	else if (command === "status") await publishStatus(pullRequest);
	else throw new Error(`Unknown command "${command}".`);
}
