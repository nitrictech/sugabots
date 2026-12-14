// Publish the comparison once per run. GitHub handles code owner reviews separately.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import {
	differenceCount,
	type ScreenshotComparison,
	type StoryName,
} from "../../packages/web/.storybook/screenshot-outcomes.ts";

const COMMENT_MARKER = "<!-- story-screenshots -->";
const LISTED_LINES = 25;

function summarize() {
	const base = `base commit \`${environment("BASE_SHA").slice(0, 7)}\``;
	if (environment("BASE_HAS_SCREENSHOTS") === "false") {
		return {
			message: `Skipped comparison because ${base} predates screenshot support.`,
			differs: false,
			failed: false,
		};
	}

	const file = environment("COMPARISON");
	if (!existsSync(file)) {
		return {
			message: `The comparison didn't finish. See [the run](${environment("RUN_URL")}).`,
			differs: false,
			failed: true,
		};
	}

	const comparison: ScreenshotComparison = JSON.parse(readFileSync(file, "utf8"));
	const { changed, added, removed, unchanged, failedStories, skipped } = comparison;
	const differs = differenceCount(comparison) > 0;
	const failed =
		!comparison.passed ||
		failedStories.length > 0 ||
		(!differs && unchanged === 0 && skipped.length === 0);
	const lines: string[] = [];
	if (failed) {
		const stories = failedStories.map(({ title, story }) => `${title} · ${story}`).join(", ");
		lines.push(
			"> [!WARNING]",
			`> Incomplete screenshot comparison. ${stories ? `Check ${stories}. ` : ""}See [the run](${environment("RUN_URL")}).`,
			"",
		);
	}
	const counts = `${unchanged} unchanged, ${skipped.length} ${skipped.length === 1 ? "story" : "stories"} skipped.`;
	if (differs) {
		const report = process.env.REPORT_URL
			? `[Open the report](${process.env.REPORT_URL}) to compare the images side by side.`
			: `See [the run](${environment("RUN_URL")}) for the report.`;
		lines.push(
			`Compared with ${base}, we found **${changed.length} changed, ${added.length} new and ${removed.length} removed** screenshots, ${counts} ${report}`,
		);
		if (changed.length) lines.push("", "**Changed**", "", ...storyList(changed));
		if (added.length) lines.push("", "**New**", "", ...storyList(added));
		if (removed.length) {
			const names = removed.map(({ name }) => `- \`${name}\``);
			lines.push("", "**Removed**", "", ...capped(names, "screenshots"));
		}
	} else if (!failed) {
		lines.push(`No screenshot differs from ${base}. ${counts}`);
	}
	return { message: lines.join("\n"), differs, failed };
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

interface Comment {
	id: number;
	user: { login: string } | null;
	body: string;
}

/** Update the bot's earlier report even when a later push clears all differences. */
async function updateComment(body: string, differs: boolean): Promise<void> {
	const repo = `${environment("GITHUB_API_URL")}/repos/${environment("GITHUB_REPOSITORY")}`;
	const comments = `${repo}/issues/${environment("PR_NUMBER")}/comments`;
	let page: string | undefined = `${comments}?per_page=100`;
	while (page) {
		const response = await github("GET", page);
		const entries = (await response.json()) as Comment[];
		const previous = entries.find(
			(comment) =>
				comment.user?.login === "github-actions[bot]" && comment.body.startsWith(COMMENT_MARKER),
		);
		if (previous) {
			await github("PATCH", `${repo}/issues/comments/${previous.id}`, body);
			return;
		}
		page = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get("link") ?? "")?.[1];
	}
	if (differs) await github("POST", comments, body);
}

async function github(method: string, url: string, body?: string): Promise<Response> {
	const response = await fetch(url, {
		method,
		headers: {
			accept: "application/vnd.github+json",
			authorization: `Bearer ${environment("GITHUB_TOKEN")}`,
			"x-github-api-version": "2022-11-28",
		},
		body: body === undefined ? undefined : JSON.stringify({ body }),
	});
	if (!response.ok) {
		throw new Error(
			`GitHub answered ${method} ${url} with ${response.status}: ${await response.text()}`,
		);
	}
	return response;
}

function environment(name: string): string {
	const value = process.env[name];
	if (!value) throw new Error(`${name} isn't set.`);
	return value;
}

const { message, differs, failed } = summarize();
const summary = `### Story screenshots\n\n${message}\n`;
appendFileSync(environment("GITHUB_STEP_SUMMARY"), summary);
if (process.env.GITHUB_TOKEN) {
	const run = `<sub>For ${environment("HEAD_SHA").slice(0, 7)}, from [this run](${environment("RUN_URL")}).</sub>`;
	await updateComment(`${COMMENT_MARKER}\n${summary}\n${run}`, differs);
}
if (failed) process.exitCode = 1;
