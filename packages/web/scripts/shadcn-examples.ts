// Writes shadcn's own docs examples, and a Storybook story for each, for every option the component
// guide (src/ui/components/<name>.md) lists for an installed component. The examples come from
// shadcn's repository at one pinned commit and are written word for word, apart from the imports
// they need to run here. The output (src/ui/primitives/examples) isn't committed; this runs before
// Storybook.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { sanitize } from "storybook/internal/csf";

/** shadcn's commit the examples come from. Move it when upgrading shadcn, then check the stories. */
const SHADCN_COMMIT = "c666d3cf934de461faf5ebfb24717cf06ab3bbd5";
const SOURCE = `https://raw.githubusercontent.com/shadcn-ui/ui/${SHADCN_COMMIT}/apps/v4`;

const WEB = resolve(import.meta.dirname, "..");
const GUIDE = join(WEB, "src/ui/components");
const OUT = join(WEB, "src/ui/primitives/examples");
const STAMP = join(OUT, ".shadcn-commit");

/**
 * What an example imports that only exists on shadcn's own site, and what stands in for it here.
 * An example needing anything not listed is left out and reported.
 */
const STAND_INS: Record<string, string> = {
	"@/hooks/use-mobile": "@/ui/primitives/use-mobile.ts",
	"@/hooks/use-media-query": "@/lib/media.ts",
	"@/hooks/use-copy-to-clipboard": "../../../../../.storybook/shadcn/use-copy-to-clipboard.ts",
	"@/registry/icons/__lucide__": "lucide-react",
	sonner: "../../../../../.storybook/shadcn/sonner.ts",
	"next/image": "../../../../../.storybook/shadcn/next-image.tsx",
};
/** Tabler icons an example uses, as the Lucide icons shadcn shows when Lucide is chosen. */
const TABLER_TO_LUCIDE: Record<string, string> = {
	IconBell: "BellIcon",
	IconBrandJavascript: "FileCodeIcon",
	IconCheck: "CheckIcon",
	IconCloud: "CloudIcon",
	IconCopy: "CopyIcon",
	IconCornerDownLeft: "CornerDownLeftIcon",
	IconFolderCode: "FolderCodeIcon",
	IconGitBranch: "GitBranchIcon",
	IconGitFork: "GitForkIcon",
	IconInfoCircle: "InfoIcon",
	IconPlus: "PlusIcon",
	IconRefresh: "RefreshCwIcon",
	IconStar: "StarIcon",
};

/**
 * Examples whose screenshots aren't compared, by example, and why: each can't look the same on
 * every run. Written into the story as its `screenshot.skip` parameter.
 */
const SCREENSHOT_SKIPS: Record<string, string> = {
	"scroll-area-horizontal-demo":
		"Its scrollbar's length is measured before its images' alt text has its final width, and isn't measured again, so it changes from run to run.",
};

/** The Storybook title of a component's examples, such as "Primitives/Button/shadcn examples". */
const storyTitle = (component: string) => `Primitives/${component}/shadcn examples`;

const exportName = (text: string) =>
	text
		.split(/[^A-Za-z0-9]+/)
		.filter(Boolean)
		.map((word) => word[0]?.toUpperCase() + word.slice(1))
		.join("");

async function fetchText(path: string): Promise<string> {
	const response = await fetch(`${SOURCE}/${path}`);
	if (!response.ok) throw new Error(`${response.status} fetching ${path}`);
	return response.text();
}

/** Each docs section's first example, keyed by its heading; the page's first example is "Demo". */
function examplesBySection(mdx: string): Map<string, string> {
	const sections = new Map<string, string>();
	for (const [index, section] of mdx.split(/^## /m).entries()) {
		const heading = index === 0 ? "Demo" : (section.split("\n")[0] ?? "").trim();
		const example = /<ComponentPreview[^>]*?\bname="([^"]+)"/.exec(section)?.[1];
		if (example) sections.set(heading, example);
	}
	return sections;
}

/** The example with its imports pointed at this app, or why it can't run here. */
function adapted(code: string): { code: string } | { missing: string } {
	let out = code
		.replace(/^"use client"\n+/, "")
		.replace(/@\/styles\/[a-z-]+\/ui\/([a-z-]+)/g, "@/ui/primitives/$1.tsx")
		.replace(/"@\/styles\/[a-z-]+\/lib\/utils"|"@\/lib\/utils"/g, '"cn"');
	if (out.includes('"@tabler/icons-react"')) {
		for (const [tabler, lucide] of Object.entries(TABLER_TO_LUCIDE)) {
			out = out.replace(new RegExp(`\\b${tabler}\\b`, "g"), lucide);
		}
		out = out.replace('"@tabler/icons-react"', '"lucide-react"');
	}
	for (const [from, to] of Object.entries(STAND_INS)) out = out.replaceAll(`"${from}"`, `"${to}"`);
	const unknown = [...out.matchAll(/from "([^"]+)"/g)]
		.map(([, path]) => path ?? "")
		.find((path) => !/^(react|lucide-react|cn)$|^(@\/ui\/|@\/lib\/|\.\.?\/)/.test(path));
	return unknown ? { missing: unknown } : { code: out };
}

/**
 * The installed shadcn components the guide documents, each with its title and the options whose
 * bullet links one of its own example stories, as
 * "- **Option** — … [Story](…/story/primitives-<title>-shadcn-examples--…)".
 */
type GuideComponent = { name: string; title: string; options: string[] };

function guideComponents(): GuideComponent[] {
	return readdirSync(GUIDE)
		.filter((file) => file.endsWith(".md"))
		.sort()
		.map((file) => ({ name: file.slice(0, -3), markdown: readFileSync(join(GUIDE, file), "utf8") }))
		.filter(
			({ name, markdown }) =>
				/^\| Ours \| (Stock|Changed)/m.test(markdown) &&
				/ui\.shadcn\.com/.test(markdown) &&
				existsSync(join(WEB, "src/ui/primitives", `${name}.tsx`)),
		)
		.map(({ name, markdown }) => {
			const title = /^# (.+)$/m.exec(markdown)?.[1]?.trim() ?? name;
			const ownStory = `/story/${sanitize(storyTitle(title))}--`;
			const options = [...markdown.matchAll(/^- \*\*(.+?)\*\*(.*)$/gm)]
				.filter(([, , rest]) => rest?.includes(ownStory))
				.flatMap(([, label]) => (label ?? "").split(" / ").map((part) => part.trim()));
			return { name, title, options };
		});
}

type Story = { exportName: string; option: string; component: string; file: string };

/** Writes one component's examples and its story file; returns the options it had to leave out. */
async function writeComponentStories({ name, title, options }: GuideComponent): Promise<string[]> {
	const sections = examplesBySection(await fetchText(`content/docs/components/base/${name}.mdx`));
	const wanted = ["Demo", ...options].flatMap((option) => {
		const file = sections.get(option);
		return file ? [{ option, file }] : [];
	});
	const fetched = await Promise.all(
		wanted.map(async ({ option, file }) => ({
			option,
			file,
			result: adapted(await fetchText(`examples/base/${file}.tsx`)),
		})),
	);
	mkdirSync(join(OUT, name));
	const skipped: string[] = [];
	const stories: Story[] = [];
	for (const { option, file, result } of fetched) {
		if ("missing" in result) {
			skipped.push(`${title} "${option}": needs ${result.missing}`);
			continue;
		}
		const component = /export (?:default )?function (\w+)/.exec(result.code)?.[1];
		if (!component) {
			skipped.push(`${title} "${option}": no exported example`);
			continue;
		}
		writeFileSync(
			join(OUT, name, `${file}.tsx`),
			result.code.replace(/export default function/, "export function"),
		);
		stories.push({ exportName: exportName(option), option, component, file });
	}
	const lines = [
		'import preview from "#storybook/preview";',
		...stories.map(
			(story) =>
				`import { ${story.component} as ${story.exportName}Example } from "./${name}/${story.file}.tsx";`,
		),
		"",
		// shadcn's examples are kept word for word, so their accessibility gaps are to-dos, not failures.
		`const meta = preview.meta({ title: ${JSON.stringify(storyTitle(title))}, parameters: { a11y: { test: "todo" } } });`,
		"",
		...stories.map((story) => {
			const skip = SCREENSHOT_SKIPS[story.file];
			const parameters = skip
				? `, parameters: { screenshot: { skip: ${JSON.stringify(skip)} } }`
				: "";
			// The demo advances from 13% to 66% after 500 ms, beyond the preview's wait for stillness.
			const play =
				story.file === "progress-demo"
					? ', play: async ({ canvas }) => { await canvas.findByRole("progressbar", { value: { now: 66 } }); }'
					: "";
			return `export const ${story.exportName} = meta.story({ name: ${JSON.stringify(story.option)}${parameters}, render: () => <${story.exportName}Example />${play} });`;
		}),
	];
	writeFileSync(join(OUT, `${name}.stories.tsx`), `${lines.join("\n")}\n`);
	return skipped;
}

// A branch switch can change the installed components or their documented options
// without changing the generator or the upstream examples.
const components = guideComponents();
const writtenFrom = createHash("sha256")
	.update(SHADCN_COMMIT)
	.update(readFileSync(import.meta.filename))
	.update(JSON.stringify(components))
	.digest("hex");
if (
	existsSync(STAMP) &&
	readFileSync(STAMP, "utf8").trim() === writtenFrom &&
	!process.argv.includes("--force")
) {
	process.exit(0);
}
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const skipped = (await Promise.all(components.map(writeComponentStories))).flat();
for (const line of skipped) console.warn(`shadcn example left out: ${line}`);
writeFileSync(STAMP, `${writtenFrom}\n`);
