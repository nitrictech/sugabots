// Checks the component guide's Storybook links (packages/web/src/ui/components/*.md) against the
// built Storybook's index: every installed component has a Story link, every option links a story
// or says why it has none, and every linked story exists. Run after `bun run build:storybook`.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const WEB = resolve(import.meta.dirname, "../packages/web");
const GUIDE = join(WEB, "src/ui/components");
const INDEX = join(WEB, "storybook-static/index.json");
const STORY_LINK = /localhost:6006\/\?path=\/story\/([a-z0-9-]+)/g;

if (!existsSync(INDEX)) {
	console.error(`${INDEX} is missing. Run \`bun run build:storybook\` first.`);
	process.exit(1);
}
const stories = new Set(Object.keys(JSON.parse(readFileSync(INDEX, "utf8")).entries as object));

const problems: string[] = [];
for (const file of readdirSync(GUIDE).filter(
	(entry) => entry.endsWith(".md") && entry !== "to-replace.md",
)) {
	const markdown = readFileSync(join(GUIDE, file), "utf8");
	const ours = /^\| Ours \| (.*?) \|$/m.exec(markdown)?.[1] ?? "";
	const story = /^\| Story \| (.*?) \|$/m.exec(markdown)?.[1];
	// Custom components have no Ours row; hooks have no Story row and nothing to render.
	const installed =
		ours.startsWith("Stock") || ours.startsWith("Changed") || (ours === "" && story !== undefined);
	if (installed && !story?.includes("localhost:6006")) problems.push(`${file}: has no Story link.`);
	if (installed) {
		for (const option of markdown.match(/^- \*\*.+$/gm) ?? []) {
			if (!option.includes("localhost:6006") && !option.includes("No story:")) {
				problems.push(`${file}: "${option.slice(0, 60)}…" links no story and doesn't say why.`);
			}
		}
	}
	for (const [, id] of markdown.matchAll(STORY_LINK)) {
		if (!stories.has(id)) problems.push(`${file}: links story "${id}", which doesn't exist.`);
	}
}
for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
