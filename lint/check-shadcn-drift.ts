// Checks each installed shadcn component against what the shadcn CLI would install now, and against
// the component guide (packages/web/src/ui/components/<name>.md): a file the guide calls Stock must
// match shadcn, and one it calls Changed must differ, so every change to a stock file is recorded
// with its reason. Biome formats and organizes both files after comment-only lines are removed.
// Needs network access to shadcn's registry.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseSync } from "oxc-parser";

const WEB = resolve(import.meta.dirname, "../packages/web");
const GUIDE = join(WEB, "src/ui/components");
const SHADCN_CLI = "shadcn@4.23.0";

/** The guide's status for a component: its "Ours" row, from the first word. */
function guideStatus(markdown: string): "stock" | "changed" | "custom" | undefined {
	const ours = /^\| Ours \| (.*?) \|$/m.exec(markdown)?.[1] ?? "";
	// A custom file that shares a shadcn component's name, such as our own toast.tsx.
	if (ours.startsWith("Custom")) return "custom";
	if (ours.startsWith("Stock")) return "stock";
	if (ours.startsWith("Changed")) return "changed";
	return undefined;
}

function withoutCommentLines(code: string, filename: string): string {
	const { comments } = parseSync(filename, code);
	let source = code;
	for (const { start, end } of comments.toReversed()) {
		const lineStart = code.lastIndexOf("\n", start - 1) + 1;
		const nextNewline = code.indexOf("\n", end);
		const lineEnd = nextNewline === -1 ? code.length : nextNewline;
		if (code.slice(lineStart, start).trim() || code.slice(end, lineEnd).trim()) continue;
		source = source.slice(0, lineStart) + source.slice(lineEnd + 1);
	}
	return source;
}

function formatted(code: string, name: string): string {
	const filename = `packages/web/src/ui/primitives/${name}.tsx`;
	// The shadcn CLI can emit unused imports that our TypeScript settings reject.
	return execFileSync(
		"bunx",
		[
			"biome",
			"check",
			"--write",
			"--unsafe",
			"--only=correctness/noUnusedImports",
			"--only=style/useImportType",
			"--only=source/organizeImports",
			`--stdin-file-path=${filename}`,
		],
		{
			cwd: resolve(WEB, "../.."),
			encoding: "utf8",
			input: withoutCommentLines(code, filename),
		},
	);
}

/** The file the CLI would write for `name`, read from its dry-run view. */
function shadcnSource(name: string): string {
	const output = execFileSync(
		"bunx",
		[SHADCN_CLI, "add", name, "--dry-run", "--view", `src/ui/primitives/${name}.tsx`],
		{
			cwd: WEB,
			encoding: "utf8",
			env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0" },
			// The CLI draws a progress spinner on stderr; keep it out of the check's output.
			stdio: "pipe",
		},
	);
	return output
		.split("\n")
		.filter((line) => line.startsWith("│ │ "))
		.map((line) => line.slice("│ │ ".length))
		.join("\n");
}

const problems: string[] = [];
for (const file of readdirSync(GUIDE).filter((entry) => entry.endsWith(".md"))) {
	const name = file.slice(0, -".md".length);
	const markdown = readFileSync(join(GUIDE, file), "utf8");
	const source = join(WEB, "src/ui/primitives", `${name}.tsx`);
	// Only shadcn components: their Docs row links shadcn. Custom components have their own entries.
	if (!existsSync(source) || !/^\| Docs \| .*ui\.shadcn\.com/m.test(markdown)) continue;
	const status = guideStatus(markdown);
	if (status === "custom") continue;
	if (!status) {
		problems.push(
			`${name}: is installed but the guide doesn't say Stock or Changed. Update components/${file}.`,
		);
		continue;
	}
	const differs =
		formatted(readFileSync(source, "utf8"), name) !== formatted(shadcnSource(name), name);
	if (status === "stock" && differs) {
		problems.push(
			`${name}: differs from shadcn but the guide says Stock. Restore it with \`bunx ${SHADCN_CLI} add ${name} --overwrite\`, or record the approved change and its reason in components/${file}.`,
		);
	}
	if (status === "changed" && !differs) {
		problems.push(
			`${name}: matches shadcn but the guide says Changed. Mark it Stock in components/${file}.`,
		);
	}
}

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
