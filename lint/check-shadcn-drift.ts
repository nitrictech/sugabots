// Compare registered primitives with the pinned CLI output, ignoring comment lines,
// formatting and import order. Only --refresh contacts the live registry.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { shadcnComponents } from "../packages/web/scripts/shadcn-components.ts";
import { adaptShadcnIcons } from "../packages/web/scripts/shadcn-icons.ts";

const WEB = resolve(import.meta.dirname, "../packages/web");
const SHADCN_CLI = "shadcn@4.23.0";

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
for (const [name, component] of Object.entries(shadcnComponents)) {
	if (!existsSync(join(WEB, "src/ui/primitives", `${name}.tsx`))) {
		problems.push(
			`${name}: missing primitive. Restore it or remove its registration before refreshing the snapshot.`,
		);
	}
	if (component.change !== undefined && !component.change.trim()) {
		problems.push(`${name}: record the UI owner's reason for the change in shadcn-components.ts.`);
	}
}

if (process.argv.includes("--refresh") && !problems.length) {
	// The CLI truncates a multi-file --view after five files, including dependencies.
	const hashes: Record<string, string> = {};
	for (const name of Object.keys(shadcnComponents)) {
		const code = shadcnSource(name);
		if (!code.trim()) throw new Error(`No shadcn CLI output for ${name}`);
		hashes[name] = fingerprint(adaptShadcnIcons(name, code), name);
	}
	writeFileSync(snapshot, `${JSON.stringify(hashes, null, "\t")}\n`);
} else {
	const hashes: Record<string, string> = JSON.parse(readFileSync(snapshot, "utf8"));
	for (const name of Object.keys(hashes)) {
		if (!Object.hasOwn(shadcnComponents, name))
			problems.push(
				`${name}: missing shadcn registration. Restore it or refresh the snapshot after an intentional removal.`,
			);
	}
	for (const [name, { change }] of Object.entries(shadcnComponents)) {
		const source = join(WEB, "src/ui/primitives", `${name}.tsx`);
		if (!Object.hasOwn(hashes, name)) {
			problems.push(`${name}: missing from lint/shadcn.json. Run bun run check:shadcn --refresh.`);
			continue;
		}
		if (!existsSync(source)) continue;
		const installed = readFileSync(source, "utf8");
		const adapted = adaptShadcnIcons(name, installed);
		if (adapted !== installed) {
			if (!process.argv.includes("--apply-icons")) {
				problems.push(`${name}: run bun run check:shadcn --apply-icons to use Suga Icons.`);
				continue;
			}
			writeFileSync(source, adapted);
		}
		const differs = fingerprint(adapted, name) !== hashes[name];
		if (!change && differs) {
			problems.push(
				`${name}: differs from stock shadcn. Restore it with \`bunx ${SHADCN_CLI} add ${name} --overwrite\`, or record the approved change and its reason in shadcn-components.ts.`,
			);
		}
		if (change && !differs) {
			problems.push(
				`${name}: matches stock shadcn. Remove its change entry from shadcn-components.ts.`,
			);
		}
	}
}
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
