import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

const script = fileURLToPath(new URL("../.github/scripts/screenshot-summary.ts", import.meta.url));
const comparison = {
	passed: true,
	changed: [],
	added: [],
	removed: [],
	unchanged: 2,
	skipped: [],
	failedStories: [],
};

function summarize(directory: string, inputs: Record<string, string> = {}) {
	return promisify(execFile)(process.execPath, [script], {
		env: {
			...process.env,
			BASE_SHA: "base",
			HEAD_SHA: "head",
			BASE_HAS_SCREENSHOTS: "true",
			COMPARISON: join(directory, "comparison.json"),
			GITHUB_STEP_SUMMARY: join(directory, "summary"),
			GITHUB_REPOSITORY: "test/repo",
			GITHUB_TOKEN: "",
			PR_NUMBER: "1",
			RUN_URL: "https://example.com/run",
			REPORT_URL: "https://example.com/report",
			...inputs,
		},
	});
}

it("reports differences once and updates the same comment when they disappear", async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "screenshot-summary-"));
	const file = join(directory.path, "comparison.json");
	const writes: string[] = [];
	let report = "";
	await using github = createServer(async (request, response) => {
		const path = request.url?.split("?")[0];
		if (request.method === "GET" && path === "/repos/test/repo/issues/1/comments") {
			response.end(
				JSON.stringify([
					{ id: 1, user: { login: "other" }, body: "<!-- story-screenshots -->" },
					{ id: 2, user: { login: "github-actions[bot]" }, body: report },
				]),
			);
			return;
		}
		writes.push(`${request.method} ${path}`);
		let body = "";
		for await (const data of request) body += data;
		report = JSON.parse(body).body;
		response.end("{}");
	});
	github.listen(0, "127.0.0.1");
	await once(github, "listening");
	const address = github.address();
	if (!address || typeof address === "string") throw new Error("Missing test server port");
	const run = () =>
		summarize(directory.path, {
			GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
			GITHUB_TOKEN: "test",
		});

	writeFileSync(file, JSON.stringify(comparison));
	await run();
	expect(writes).toEqual([]);

	writeFileSync(file, JSON.stringify({ ...comparison, removed: [{ name: "outline-dark" }] }));
	await run();
	expect(writes).toEqual(["POST /repos/test/repo/issues/1/comments"]);
	expect(report).toContain("1 removed");
	expect(report).toContain("[Open the report](https://example.com/report)");
	expect(report).toContain("outline-dark");

	writeFileSync(file, JSON.stringify(comparison));
	await run();
	expect(writes).toEqual([
		"POST /repos/test/repo/issues/1/comments",
		"PATCH /repos/test/repo/issues/comments/2",
	]);
	expect(report).toContain("No screenshot differs");
	expect(report).not.toContain("Open the report");
});

it("allows an unsupported base but fails missing or incomplete comparisons even without comment access", async () => {
	using directory = mkdtempDisposableSync(join(tmpdir(), "screenshot-summary-"));
	const run = (inputs?: Record<string, string>) => summarize(directory.path, inputs);
	await run({ BASE_HAS_SCREENSHOTS: "false" });
	await expect(run()).rejects.toMatchObject({ code: 1 });
	for (const result of [
		{ ...comparison, passed: false },
		{ ...comparison, failedStories: [{ title: "Primitives/Button", story: "Outline" }] },
		{ ...comparison, unchanged: 0 },
	]) {
		writeFileSync(join(directory.path, "comparison.json"), JSON.stringify(result));
		await expect(run()).rejects.toMatchObject({ code: 1 });
	}
	const summary = readFileSync(join(directory.path, "summary"), "utf8");
	expect(summary).toContain("Skipped comparison");
	expect(summary).toContain("The comparison didn't finish");
	expect(summary).toContain("Primitives/Button");
});
