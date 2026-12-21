// Verify both the published Docs pages and the component manifest read by docs-show.
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { shadcnComponents } from "../packages/web/scripts/shadcn-components.ts";

type Story = { id: string; name: string; description?: string };
type Guide = {
	id: string;
	path: string;
	description?: string;
	/** The file that defines the component the guide documents. */
	definedInFile?: string;
	stories: Story[];
};
type Reference = { $ref: string };
type Docgen = { name: string; description?: string; reactComponentMeta?: { filePath?: string } };
type StoryDocs = { id: string; path: string; import?: string; stories: Record<string, Story> };

const web = resolve(import.meta.dirname, "../packages/web");
const build = join(web, "storybook-static");
const index = join(build, "index.json");
const manifest = join(build, "manifests/components.json");
if (!existsSync(index) || !existsSync(manifest)) {
	console.error("Run bun run build:storybook before checking component guides.");
	process.exit(1);
}
const entries = JSON.parse(readFileSync(index, "utf8")).entries as Record<string, { type: string }>;
const guides = readGuides();
const byPath = new Map(guides.map((guide) => [guide.path, guide]));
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
	guides
		.filter(
			(guide) =>
				/^\.\/src\/ui\/primitives\/[^/]+\.stories\.tsx$/.test(guide.path) &&
				guide.description?.trim(),
		)
		.map((guide) => guide.definedInFile),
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
	if (guide?.definedInFile !== `src/ui/primitives/${name}.tsx`) {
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

/** Each component's guide, from the docgen and story docs Storybook's manifest refers to. */
function readGuides(): Guide[] {
	const listed = JSON.parse(readFileSync(manifest, "utf8")).components as Record<
		string,
		{ docgen: Reference; stories: Reference }
	>;
	return Object.values(listed).map((component) => {
		const docgen = referenced<Docgen>(component.docgen);
		const docs = referenced<StoryDocs>(component.stories);
		return {
			id: docs.id,
			path: docs.path,
			description: docgen.description,
			definedInFile: docgen.reactComponentMeta?.filePath ?? importedFile(docs, docgen.name),
			stories: Object.values(docs.stories),
		};
	});
}

/** The value a manifest reference points at: a file beside the manifest, then a path within it. */
function referenced<Value>({ $ref }: Reference): Value {
	const [file = "", pointer = ""] = $ref.split("#");
	const document: unknown = JSON.parse(readFileSync(join(dirname(manifest), file), "utf8"));
	return pointer
		.split("/")
		.slice(1)
		.reduce((value: unknown, key) => (value as Record<string, unknown>)[key], document) as Value;
}

/**
 * The file the story docs import `name` from. Storybook's docgen names no file
 * for a component that takes no props, such as `PrivateMark`.
 */
function importedFile(docs: StoryDocs, name: string): string | undefined {
	const imported = new RegExp(`^import \\{[^}]*\\b${name}\\b[^}]*\\} from '([^']+)';$`, "m");
	const from = imported.exec(docs.import ?? "")?.[1];
	return from === undefined ? undefined : posix.join(posix.dirname(docs.path), from);
}
