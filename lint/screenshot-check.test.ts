import { execFile } from "node:child_process";
import { once } from "node:events";
import {
	copyFileSync,
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { hasCompleteScreenshots } from "../packages/web/.storybook/screenshot-outcomes.ts";

it("requires both themes for the same story unless the skip has a reason", () => {
	const story = "primitives-button--outline";
	const dark = { name: "outline-dark", theme: "dark", outcome: "unchanged" } as const;
	const light = { name: "outline-light", theme: "light", outcome: "changed" } as const;
	expect(hasCompleteScreenshots(story, undefined)).toBe(false);
	expect(hasCompleteScreenshots(story, { captures: [dark] })).toBe(false);
	expect(hasCompleteScreenshots(story, { captures: [dark, dark] })).toBe(false);
	expect(hasCompleteScreenshots(story, { captures: [dark, light] })).toBe(true);
	expect(hasCompleteScreenshots(story, { skipped: " " })).toBe(false);
	expect(hasCompleteScreenshots(story, { skipped: "Shows the current time." })).toBe(true);
});

it("applies reviews only to a verified comparison for this PR, base and head", async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "screenshot-check-"));
	const file = (name: string) => join(directory.path, name);
	mkdirSync(file("scripts"));
	const script = file("scripts/screenshot-status.ts");
	copyFileSync(new URL("../.github/scripts/screenshot-status.ts", import.meta.url), script);
	writeFileSync(file("CODEOWNERS"), "/packages/web/src/ui/primitives/ @owner");
	const pr = { number: 1, head: { sha: "head" }, base: { ref: "main", sha: "base" } };
	const previousBase = { ...pr, base: { ref: "parent", sha: "parent-tip" } };
	let currentPullRequest = pr;
	const run = (id: number, pullRequest: typeof pr) => ({
		id,
		path: ".github/workflows/screenshot-comparison.yml",
		status: "completed",
		conclusion: "success",
		pull_requests: [pullRequest],
	});
	let review = "APPROVED";
	let pending = false;
	const runUrl = "https://example.com/run";
	const states: string[] = [];
	await using github = createServer(async (request, response) => {
		const path = request.url?.split("?")[0];
		if (path?.startsWith("/repos/test/repo/statuses/")) {
			let body = "";
			for await (const data of request) body += data;
			states.push(JSON.parse(body).state);
			response.end("{}");
		} else if (path?.endsWith("/pulls/1")) {
			response.end(JSON.stringify(currentPullRequest));
		} else if (path?.endsWith("/actions/runs")) {
			response.end(
				JSON.stringify({
					workflow_runs: [run(3, previousBase), run(2, { ...pr, number: 2 }), run(1, pr)],
				}),
			);
		} else if (path?.endsWith("/head/status")) {
			response.end(
				JSON.stringify({
					statuses: [
						{ context: "Screenshots", target_url: runUrl, state: pending ? "pending" : "success" },
					],
				}),
			);
		} else if (path?.endsWith("/reviews")) {
			response.end(JSON.stringify([{ user: { login: "owner" }, state: review }]));
		} else {
			response.end("[]");
		}
	});
	github.listen(0, "127.0.0.1");
	await once(github, "listening");
	const address = github.address();
	if (!address || typeof address === "string") throw new Error("Missing test server port");
	const command = (name: string, pullRequest = pr, inputs: Record<string, string> = {}) => {
		writeFileSync(file("event.json"), JSON.stringify({ pull_request: pullRequest }));
		return promisify(execFile)(process.execPath, [script, name], {
			env: {
				...process.env,
				RUNNER_TEMP: directory.path,
				RUN_URL: runUrl,
				GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
				GITHUB_REPOSITORY: "test/repo",
				GITHUB_EVENT_PATH: file("event.json"),
				GITHUB_STEP_SUMMARY: file("summary"),
				GITHUB_OUTPUT: file("output"),
				GITHUB_TOKEN: "test",
				CAN_WRITE: "true",
				COMPARISON: file("comparison.json"),
				RESULT_AVAILABLE: "true",
				...inputs,
			},
		});
	};
	writeFileSync(
		file("comparison.json"),
		JSON.stringify({
			passed: true,
			changed: [],
			added: [],
			removed: [{ name: "outline-dark" }],
			unchanged: 0,
			skipped: [],
			failedStories: [],
		}),
	);
	await command("compared");
	await command("find-run");
	expect(readFileSync(file("output"), "utf8")).toContain("id=1\n");
	await command("status");
	review = "DISMISSED";
	await command("status");
	expect(states).toEqual(["success", "failure"]);

	review = "APPROVED";
	states.length = 0;
	currentPullRequest = previousBase;
	await command("status");
	expect(states).toEqual([]);
	currentPullRequest = pr;
	const missing = { RESULT_AVAILABLE: "false" };
	pending = true;
	await command("status", pr, { ...missing, COMPARISON_RUNNING: "true" });
	expect(states).toEqual([]);
	pending = false;
	await expect(command("status", pr, missing)).rejects.toThrow("No comparison result available");
	expect(states).toEqual(["failure"]);
	for (const change of [
		previousBase,
		{ ...pr, base: { ...pr.base, sha: "other" } },
		{ ...pr, head: { sha: "other" } },
		{ ...pr, number: 2 },
	]) {
		states.length = 0;
		await expect(command("status", change)).rejects.toThrow("different pull request, head or base");
		expect(states).toEqual(["failure"]);
	}
	states.length = 0;
	await command("compared", pr, { BASE_HAS_SCREENSHOTS: "false" });
	await command("status");
	expect(states).toEqual(["success"]);
}, 15_000);
