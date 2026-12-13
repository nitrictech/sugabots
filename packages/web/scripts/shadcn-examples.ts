// Generate Storybook examples from the pinned shadcn source. Keep app guidance in
// the generated stories so neither the CLI output nor the examples need edits.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type ShadcnComponent, shadcnComponents } from "./shadcn-components.ts";
import { withSugaIcons } from "./shadcn-icons.ts";

/** shadcn's commit the examples come from. Move it when upgrading shadcn, then check the stories. */
const SHADCN_COMMIT = "c666d3cf934de461faf5ebfb24717cf06ab3bbd5";
const SOURCE = `https://raw.githubusercontent.com/shadcn-ui/ui/${SHADCN_COMMIT}/apps/v4`;

const WEB = resolve(import.meta.dirname, "..");
const OUT = join(WEB, "src/ui/primitives/examples");
const STAMP = join(OUT, ".shadcn-commit");

/**
 * What an example imports that only exists on shadcn's own site, and what stands in for it here.
 * Fail on unmapped imports so the registry can't silently lose a story.
 */
const STAND_INS: Record<string, string> = {
	"@/hooks/use-mobile": "@/ui/primitives/use-mobile.ts",
	"@/hooks/use-media-query": "@/lib/media.ts",
	"@/hooks/use-copy-to-clipboard": "../../../../../.storybook/shadcn/use-copy-to-clipboard.ts",
	sonner: "../../../../../.storybook/shadcn/sonner.ts",
	"next/image": "../../../../../.storybook/shadcn/next-image.tsx",
};

/** Alternatives for the upstream examples only. New names without a match fail generation. */
const EXAMPLE_ICONS: Record<string, string> = {
	AlertCircle: "CircleAlert",
	AlertTriangle: "TriangleAlert",
	AppWindow: "PanelsTopLeft",
	AudioWaveform: "AudioLines",
	BadgeCheck: "CircleCheck",
	Bluetooth: "Plug",
	Bookmark: "Pin",
	BrandJavascript: "FileCode",
	Building2: "Building",
	CalendarPlus: "CalendarClock",
	CheckCircle2: "CircleCheck",
	CircleFadingArrowUp: "ArrowUp",
	CircleFadingPlus: "Plus",
	Command: "Keyboard",
	FolderCode: "Folder",
	FolderSearch: "Search",
	Forward: "ArrowUpRight",
	Frame: "Canvas",
	GalleryVerticalEnd: "Library",
	GitFork: "Network",
	HelpCircle: "CircleHelp",
	InfoCircle: "Info",
	Languages: "Globe",
	Layout: "LayoutTemplate",
	MailCheck: "Mail",
	Map: "Globe",
	MessageSquare: "MessageCircle",
	Minimize: "Shrink",
	MoreHorizontal: "Ellipsis",
	Palette: "Pencil",
	PieChart: "ChartColumn",
	RefreshCw: "Refresh",
	Save: "Check",
	Settings2: "Sliders",
	Share: "ArrowUpRight",
	Shield: "ShieldCheck",
	Tag: "StickyNote",
	Trash2: "Trash",
	UserRoundX: "User",
	VolumeOff: "BellOff",
	Wallet: "Smartphone",
};

/**
 * Examples whose screenshots aren't compared, by example, and why: each can't look the same on
 * every run. Written into the story as its `screenshot.skip` parameter.
 */
const SCREENSHOT_SKIPS: Record<string, string> = {
	"scroll-area-horizontal-demo":
		"Its scrollbar's length is measured before its images' alt text has its final width, and isn't measured again, so it changes from run to run.",
};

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
	for (const [from, to] of Object.entries(STAND_INS)) out = out.replaceAll(`"${from}"`, `"${to}"`);
	out = withSugaIcons(out, EXAMPLE_ICONS);
	const unknown = [...out.matchAll(/from "([^"]+)"/g)]
		.map(([, path]) => path ?? "")
		.find((path) => !/^(react|@nitric\/suga-icons|cn)$|^(@\/ui\/|@\/lib\/|\.\.?\/)/.test(path));
	return unknown ? { missing: unknown } : { code: out };
}

type Story = { exportName: string; option: string; component: string; file: string };

async function writeComponentStories(name: string, component: ShadcnComponent) {
	const title = name
		.split("-")
		.map((word) => exportName(word))
		.join(" ");
	const sections = examplesBySection(await fetchText(`content/docs/components/base/${name}.mdx`));
	const guidance: Record<string, string> = {
		Demo: [component.description, component.change].filter(Boolean).join(" "),
		...component.examples,
	};
	const wanted = Object.keys(guidance).map((option) => {
		const file = sections.get(option);
		if (!file)
			throw new Error(`Missing shadcn example for ${name} (${option}) at ${SHADCN_COMMIT}`);
		return { option, file };
	});
	const fetched = await Promise.all(
		wanted.map(async ({ option, file }) => ({
			option,
			file,
			result: adapted(await fetchText(`examples/base/${file}.tsx`)),
		})),
	);
	mkdirSync(join(OUT, name));
	const stories: Story[] = [];
	for (const { option, file, result } of fetched) {
		if ("missing" in result) throw new Error(`${title} "${option}" needs ${result.missing}`);
		const example = /export (?:default )?function (\w+)/.exec(result.code)?.[1];
		if (!example) throw new Error(`${title} "${option}" has no exported example`);
		writeFileSync(
			join(OUT, name, `${file}.tsx`),
			result.code.replace(/export default function/, "export function"),
		);
		stories.push({ exportName: exportName(option), option, component: example, file });
	}
	const symbol = component.root ?? exportName(name);
	const lines = [
		'import preview from "#storybook/preview";',
		`import { ${symbol} } from "../${name}.tsx";`,
		...stories.map(
			(story) =>
				`import { ${story.component} as ${story.exportName}Example } from "./${name}/${story.file}.tsx";`,
		),
		"",
		// shadcn's examples are kept word for word, so their accessibility gaps are to-dos, not failures.
		`const meta = preview.meta({ title: "Primitives/${title}/shadcn examples", component: ${symbol}, parameters: { a11y: { test: "todo" } } });`,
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
			// The MCP reads comments on story exports but skips comments on the meta.
			return `/** ${guidance[story.option]} */\nexport const ${story.exportName} = meta.story({ name: ${JSON.stringify(story.option)}${parameters}, render: () => <${story.exportName}Example />${play} });`;
		}),
	];
	writeFileSync(join(OUT, `${name}.stories.tsx`), `${lines.join("\n")}\n`);
}

// A branch switch can change the installed components or their documented options
// without changing the generator or the upstream examples.
const writtenFrom = createHash("sha256")
	.update(SHADCN_COMMIT)
	.update(readFileSync(import.meta.filename))
	.update(readFileSync(join(import.meta.dirname, "shadcn-icons.ts")))
	.update(JSON.stringify(shadcnComponents))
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
await Promise.all(
	Object.entries(shadcnComponents).map(([name, component]) =>
		writeComponentStories(name, component),
	),
);
writeFileSync(STAMP, `${writtenFrom}\n`);
