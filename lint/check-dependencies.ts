import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { cruise } from "dependency-cruiser";
import config from "../.dependency-cruiser.cjs";
import { uiViolations, type Violation } from "./ui-use.ts";

type Counts = Record<string, Record<string, number>>;

async function dependencies() {
	const { output } = await cruise(
		["packages"],
		{ ...config.options, ruleSet: config, validate: true },
		{
			// Resolving just this prefix leaves the website's own @/ alias alone.
			alias: { "@/ui": resolve("packages/web/src/ui") },
		},
	);
	if (typeof output === "string") throw new Error("Expected the dependency graph");
	const imports = new Map<string, Map<string, string>>();
	for (const { from, to, unresolvedTo, rule, cycle } of output.summary.violations) {
		if (!rule.name.startsWith("ui-")) {
			console.error(rule.name, from, "->", to, cycle?.map((step) => step.name).join(" -> ") ?? "");
			process.exitCode = 1;
			continue;
		}
		// Record the public package specifier, never Bun's versioned node_modules path.
		const targets = imports.get(from) ?? new Map<string, string>();
		targets.set(
			unresolvedTo ?? to,
			to.startsWith("packages/web/src/")
				? to.replace("packages/web/src/", "@/")
				: (unresolvedTo ?? to),
		);
		imports.set(from, targets);
	}
	return { imports, modules: output.modules };
}

async function measure() {
	const { imports, modules } = await dependencies();
	const ui: Counts = {};
	const elements: Counts = {};
	const details = new Map<string, Violation[]>();
	for (const file of modules.map(({ source }) => source).sort()) {
		if (
			!imports.has(file) &&
			(!file.startsWith("packages/web/src/") ||
				!/\.[cm]?[jt]sx?$/.test(file) ||
				file.startsWith("packages/web/src/ui/primitives/"))
		)
			continue;
		const found = uiViolations(file, readFileSync(file, "utf8"), imports.get(file));
		if (!found.length) continue;
		details.set(file, found);
		const groups = Map.groupBy(found, (violation) => violation.key);
		for (const key of [...groups.keys()].sort()) {
			const group = groups.get(key);
			if (!group) continue;
			const counts = group[0]?.productElement ? elements : ui;
			counts[file] ??= {};
			counts[file][key] = group.length;
		}
	}
	// Start the new rule with its own counts while preserving every existing limit.
	const records = [
		{ path: "lint/ui-ratchet.json", counts: ui },
		{ path: "lint/ui-element-ratchet.json", counts: elements },
	];
	return { records, details };
}

// A PR editing the record itself must still fit under the base branch's counts.
// The first PR introducing this file has no earlier counts to compare against.
function baseCounts(record: string) {
	const base = process.env.UI_RATCHET_BASE;
	if (!base) return;
	const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" });
	if (!git("ls-tree", "--name-only", base, "--", record).trim()) return;
	return JSON.parse(git("show", `${base}:${record}`)) as Counts;
}

export function changes(actual: Counts, recorded: Counts, base?: Counts) {
	const increases: { file: string; key: string; count: number; allowed: number }[] = [];
	const stale: string[] = [];
	for (const file of new Set([...Object.keys(actual), ...Object.keys(recorded)])) {
		for (const key of new Set([
			...Object.keys(actual[file] ?? {}),
			...Object.keys(recorded[file] ?? {}),
		])) {
			const count = actual[file]?.[key] ?? 0;
			const saved = recorded[file]?.[key] ?? 0;
			const allowed = base ? Math.min(saved, base[file]?.[key] ?? 0) : saved;
			if (count > allowed) increases.push({ file, key, count, allowed });
			if (count < saved) stale.push(`${file} ${key}: ${saved} -> ${count}`);
		}
	}
	return { increases, stale };
}

if (import.meta.main) {
	const { records, details } = await measure();
	const results = records.map(({ path, counts }) => {
		const recorded: Counts = JSON.parse(readFileSync(path, "utf8"));
		return changes(counts, recorded, baseCounts(path));
	});
	const increases = results.flatMap((result) => result.increases);
	const stale = results.flatMap((result) => result.stale);
	if (increases.length) {
		for (const { file, key, allowed, count } of increases) {
			console.error(`${file} ${key}: ${allowed} -> ${count}`);
			for (const violation of details.get(file) ?? []) {
				if (violation.key === key) console.error(violation.detail);
			}
		}
		process.exitCode = 1;
	}
	if (process.argv.includes("--update") && !process.exitCode) {
		for (const { path, counts } of records) {
			writeFileSync(path, `${JSON.stringify(counts, null, "\t")}\n`);
		}
	} else if (stale.length) {
		console.error(`Lower the UI ratchet with bun run lint:ui --update\n${stale.join("\n")}`);
		process.exitCode = 1;
	}
}
