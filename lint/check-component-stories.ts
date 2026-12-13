// Verify both the published Docs pages and the component manifest read by docs-show.
import { existsSync, globSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { shadcnComponents } from "../packages/web/scripts/shadcn-components.ts";

type Guide = {
	id: string;
	path: string;
	description?: string;
	reactDocgen?: { definedInFile?: string };
	stories: { id: string; name: string; description?: string }[];
};

const web = resolve(import.meta.dirname, "../packages/web");
const build = join(web, "storybook-static");
const index = join(build, "index.json");
const manifest = join(build, "manifests/components.json");
if (!existsSync(index) || !existsSync(manifest)) {
	console.error("Run bun run build:storybook before checking component guides.");
	process.exit(1);
}
const entries = JSON.parse(readFileSync(index, "utf8")).entries as Record<string, { type: string }>;
const guides = JSON.parse(readFileSync(manifest, "utf8")).components as Record<string, Guide>;
const byPath = new Map(Object.values(guides).map((guide) => [guide.path, guide]));
const problems: string[] = [];

for (const file of globSync("src/**/*.stories.tsx", { cwd: web })) {
	const path = file.replaceAll("\\", "/");
	const guide = byPath.get(`./${path}`);
	if (!guide || entries[`${guide.id}--docs`]?.type !== "docs" || !guide.stories.length) {
		problems.push(`${path}: expected a Docs page and at least one story.`);
		continue;
	}
	for (const story of guide.stories) {
		if (entries[story.id]?.type !== "story") problems.push(`${path}: missing story ${story.id}.`);
	}
}

// An omitted shadcn registration must not silently turn an installed primitive into a custom one.
const retired = readFileSync(join(web, "src/ui/components/to-replace.md"), "utf8");
const custom = new Set(
	Object.values(guides)
		.filter(
			(guide) =>
				/^\.\/src\/ui\/primitives\/[^/]+\.stories\.tsx$/.test(guide.path) &&
				guide.description?.trim(),
		)
		.map((guide) => guide.reactDocgen?.definedInFile),
);
for (const file of globSync("*.tsx", { cwd: join(web, "src/ui/primitives") })) {
	if (
		file.includes(".stories.") ||
		file.includes(".test.") ||
		retired.includes(`(../primitives/${file})`)
	)
		continue;
	if (
		!Object.hasOwn(shadcnComponents, file.slice(0, -4)) &&
		!custom.has(`src/ui/primitives/${file}`)
	) {
		problems.push(
			`${file}: register the shadcn primitive or document its custom component with JSDoc and a colocated story.`,
		);
	}
}

for (const [name, component] of Object.entries(shadcnComponents)) {
	const guide = byPath.get(`./src/ui/primitives/examples/${name}.stories.tsx`);
	if (guide?.reactDocgen?.definedInFile !== `src/ui/primitives/${name}.tsx`) {
		problems.push(`${name}: generated Docs must reference the installed primitive.`);
		continue;
	}
	for (const option of ["Demo", ...Object.keys(component.examples ?? {})]) {
		const story = guide.stories.find((story) => story.name === option);
		if (!story?.description?.trim())
			problems.push(`${name}: missing story or usage notes for "${option}".`);
	}
}

for (const file of ["COMPONENTS.md", "components/to-replace.md"]) {
	const guide = readFileSync(join(web, "src/ui", file), "utf8");
	for (const [, kind, id] of guide.matchAll(
		/localhost:6006\/\?path=\/(story|docs)\/([a-z0-9-]+)/g,
	)) {
		if (id && entries[id]?.type !== kind) problems.push(`${file}: unknown ${kind} link "${id}".`);
	}
}

for (const problem of problems) console.error(problem);
if (problems.length > 0) process.exit(1);
