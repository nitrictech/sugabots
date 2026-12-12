// Compare each Stock or Changed guide entry with the pinned CLI output, ignoring comment lines,
// formatting and import order. Only --refresh contacts the live registry.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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

function fingerprint(code: string, name: string): string {
	const filename = `packages/web/src/ui/primitives/${name}.tsx`;
	// The shadcn CLI can emit unused imports that our TypeScript settings reject.
	const formatted = execFileSync(
		"bunx",
		[
			"--no-install",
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
	return createHash("sha256").update(formatted.replaceAll("\r\n", "\n")).digest("hex");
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
		.split(/\r?\n/)
		.filter((line) => line.startsWith("│ │ "))
		.map((line) => line.slice("│ │ ".length))
		.join("\n");
}

const snapshot = join(import.meta.dirname, "shadcn.json");
const problems: string[] = [];
const components = new Map<string, "stock" | "changed">();
for (const file of readdirSync(GUIDE)
	.sort()
	.filter((entry) => entry.endsWith(".md"))) {
	const name = file.slice(0, -".md".length);
	const markdown = readFileSync(join(GUIDE, file), "utf8");
	const source = join(WEB, "src/ui/primitives", `${name}.tsx`);
	// Only shadcn components: their Docs row links shadcn. Custom components have their own entries.
	if (!existsSync(source) || !/^\| Docs \| .*ui\.shadcn\.com/m.test(markdown)) continue;
	const status = guideStatus(markdown);
	if (status === "custom") continue;
	if (!status) {
		problems.push(
			`${name}: is installed but the guide doesn't say Stock or Changed. Update components/${name}.md.`,
		);
		continue;
	}
	components.set(name, status);
}

if (process.argv.includes("--refresh") && !problems.length) {
	// The CLI truncates a multi-file --view after five files, including dependencies.
	const hashes: Record<string, string> = {};
	for (const name of components.keys()) {
		const code = shadcnSource(name);
		if (!code.trim()) throw new Error(`No shadcn CLI output for ${name}`);
		hashes[name] = fingerprint(code, name);
	}
	writeFileSync(snapshot, `${JSON.stringify(hashes, null, "\t")}\n`);
} else {
	const hashes: Record<string, string> = JSON.parse(readFileSync(snapshot, "utf8"));
	for (const name of Object.keys(hashes)) {
		if (!components.has(name))
			problems.push(
				`${name}: missing shadcn file or guide. Restore it or refresh the snapshot after an intentional removal.`,
			);
	}
	for (const [name, status] of components) {
		const source = join(WEB, "src/ui/primitives", `${name}.tsx`);
		if (!Object.hasOwn(hashes, name)) {
			problems.push(`${name}: missing from lint/shadcn.json. Run bun run check:shadcn --refresh.`);
			continue;
		}
		const differs = fingerprint(readFileSync(source, "utf8"), name) !== hashes[name];
		if (status === "stock" && differs) {
			problems.push(
				`${name}: differs from shadcn but the guide says Stock. Restore it with \`bunx ${SHADCN_CLI} add ${name} --overwrite\`, or record the approved change and its reason in components/${name}.md.`,
			);
		}
		if (status === "changed" && !differs) {
			problems.push(
				`${name}: matches shadcn but the guide says Changed. Mark it Stock in components/${name}.md.`,
			);
		}
	}
}
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
