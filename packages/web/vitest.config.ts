import {
	existsSync,
	globSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";
import { sanitize } from "storybook/internal/csf";
import { loadCsf } from "storybook/internal/csf-tools";
import { searchForWorkspaceRoot } from "vite";
import { mergeConfig, type ViteUserConfig } from "vitest/config";
import type { Reporter, TestModule } from "vitest/node";
import {
	COMPARISON_DIRECTORY,
	COMPARISON_FILE,
	differenceCount,
	hasCompleteScreenshots,
	nameInStoryId,
	type ScreenshotComparison,
	THEMES,
} from "./.storybook/screenshot-outcomes.ts";
import { SCREENSHOT_SECTIONS } from "./.storybook/screenshot-sections.ts";
import viteConfig from "./.storybook/vite.config.ts";

type ScreenshotMode = "compare" | "update";

/**
 * Whether the story tests also take screenshots. Unset, as usual, they take none. `update` draws
 * each covered story into the screenshot folder. `compare` compares each with the screenshot of
 * its name there, drawn from another commit, and records what differs without failing the story.
 * See "Screenshots" in CONTRIBUTING.md.
 */
const screenshotMode = readScreenshotMode(process.env.STORY_SCREENSHOTS);

const PACKAGE_DIRECTORY = fileURLToPath(new URL(".", import.meta.url));

/**
 * The screenshot folder, where `update` draws and `compare` finds what it compares with: a folder
 * per segment of a story's title, the last holding a PNG per story and theme.
 * `STORY_SCREENSHOTS_DIRECTORY` names it, from this package; it's `screenshots` here otherwise,
 * which git ignores. CI sets it for a base commit's own copy of this file too, so keep its name.
 */
const screenshotDirectory = resolve(
	PACKAGE_DIRECTORY,
	process.env.STORY_SCREENSHOTS_DIRECTORY || "screenshots",
);

/** Where a comparison's file and images go. A run that compares empties it first. */
const comparisonDirectory = resolve(PACKAGE_DIRECTORY, COMPARISON_DIRECTORY);

const storyTests: ViteUserConfig = {
	plugins: [
		storybookTest({
			configDir: fileURLToPath(new URL("./.storybook/", import.meta.url)),
			storybookScript: "bun run storybook",
		}),
	],
	publicDir: fileURLToPath(new URL("./.storybook/public", import.meta.url)),
	test: {
		name: "storybook",
		// A story's waits each take up to 10 seconds on a busy machine (see the preview), and the
		// accessibility check up to 5 more, so this leaves room for a real miss to fail as itself.
		testTimeout: 30_000,
		browser: {
			enabled: true,
			provider: playwright({
				contextOptions: {
					// Stories assert US-formatted dates, so the browser must not take the machine's locale.
					locale: "en-US",
					// Playwright's default, stated because screenshots are compared pixel for pixel.
					deviceScaleFactor: 1,
				},
				// Some of shadcn's examples show images from other sites, which arrive at different
				// times and can change. Taking screenshots, the browser reaches no other site, so
				// those images fail to load the same way on every run.
				launchOptions:
					screenshotMode === undefined
						? undefined
						: { args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] },
			}),
			headless: true,
			instances: [{ browser: "chromium" }],
		},
	},
};

export default mergeConfig(
	viteConfig,
	screenshotMode === undefined
		? storyTests
		: mergeConfig(storyTests, screenshotConfig(screenshotMode)),
);

/** What taking screenshots adds to the story tests. */
function screenshotConfig(mode: ScreenshotMode): ViteUserConfig {
	if (mode === "compare" && !existsSync(screenshotDirectory)) {
		throw new Error(
			`There are no screenshots to compare with in ${screenshotDirectory}. Draw them first, on the commit to compare with, with STORY_SCREENSHOTS=update. See "Screenshots" in CONTRIBUTING.md.`,
		);
	}
	const drawn = new Set<string>();
	return {
		// What screenshots.ts imports beyond the setup files Storybook's addon already has bundled
		// ahead. Found mid-run instead, it makes Vite bundle again and the first run fails.
		optimizeDeps: { include: ["storybook/internal/csf"] },
		// Vitest writes only where Vite may serve from, and CI draws a base commit's screenshots
		// outside its copy of the repository.
		server:
			mode === "update"
				? { fs: { allow: [searchForWorkspaceRoot(PACKAGE_DIRECTORY), screenshotDirectory] } }
				: undefined,
		test: {
			setupFiles: [fileURLToPath(new URL("./.storybook/screenshots.ts", import.meta.url))],
			// A run that takes screenshots runs only the stories it captures. A story of a screen on
			// fixtures that fails now and then would otherwise fail it.
			exclude: storyFilesNotCaptured(),
			// Set here so the environment can't change it. `all` writes each screenshot that's missing
			// or differs, and leaves one that still matches as it is. `none` never writes to the
			// screenshot folder: a capture with no screenshot of its name goes to the comparison's.
			update: mode === "update" ? "all" : "none",
			reporters: [
				"default",
				mode === "update" ? removeUndrawnScreenshots(drawn) : writeComparison(),
			],
			// Storybook's addon turns off writing files from the browser unless this asks for it.
			// Vitest writes screenshots, and the captures that differ from them.
			api: { allowWrite: true },
			browser: {
				expect: {
					toMatchScreenshot: {
						comparatorName: "pixelmatch",
						// A pixel differs once its color moves more than about 2 levels of 255, unless
						// pixelmatch finds it to be an edge's smoothing, and more than 10 such pixels make
						// the capture differ. Drawing the same story twice moved rounded corners' edges by
						// up to 2 levels, and up to 3 pixels of an icon's edge by more, so anything stricter
						// finds differences in stories that didn't change. A changed color or size moves
						// far more pixels.
						comparatorOptions: { threshold: 0.01, allowedMismatchedPixels: 10 },
						// Vitest's defaults too, stated because the comparison depends on them: animations
						// and transitions end or stop, and the text caret is hidden, for each capture.
						screenshotOptions: { animations: "disabled", caret: "hide", scale: "css" },
						// How long Vitest may keep capturing until two captures in a row match. Its 5
						// seconds isn't always enough while the machine runs the other stories too.
						// `screenshots.ts` allows for two of these per story.
						timeout: 15_000,
						resolveScreenshotPath: (capture) => {
							const path = screenshotPath(captureName(capture));
							drawn.add(path);
							return path;
						},
						// Vitest names the capture that differs `<name>-actual` and the image of the
						// difference `<name>-diff`. A capture with no screenshot of its name is
						// `<name>-reference`, the screenshot Vitest would have made of it.
						resolveDiffPath: (capture) => comparisonImagePath(captureName(capture)),
					},
				},
			},
		},
	};
}

function readScreenshotMode(value: string | undefined): ScreenshotMode | undefined {
	if (value === undefined || value === "") return undefined;
	if (value === "compare" || value === "update") return value;
	throw new Error(
		`STORY_SCREENSHOTS is "${value}". Set it to "compare" or "update", or leave it unset to take no screenshots.`,
	);
}

/** What Vitest says of a capture when it asks where its screenshot or difference goes. */
type Capture = { arg: string; root: string; testFileDirectory: string; testFileName: string };

/** The name screenshots.ts gives a capture, as a path below a folder of screenshots. */
function captureName({ arg, root, testFileDirectory, testFileName }: Capture): string {
	const { title } = readStoryFile(resolve(root, testFileDirectory, testFileName));
	return screenshotName(title, arg);
}

/**
 * A screenshot's path below a folder of screenshots, without `.png`: a folder for each segment of
 * its story's title, as Storybook writes them in story ids, then the name `screenshots.ts` gives
 * it, such as `primitives/button/shadcn-examples/default-dark`. The browser has only the story's
 * id, in which the title's segments run together, so the title is read from the story's file
 * here, with Storybook's own parser.
 */
function screenshotName(title: string, name: string): string {
	return [...title.split("/").map(sanitize), name].join("/");
}

/** Where the screenshot named `name` is in the screenshot folder. */
function screenshotPath(name: string): string {
	return resolve(screenshotDirectory, `${name}.png`);
}

/** Where the comparison's image named `name` is, such as a capture that differs. */
function comparisonImagePath(name: string): string {
	return resolve(comparisonDirectory, "images", `${name}.png`);
}

function readStoryFile(storyFile: string) {
	const csf = loadCsf(readFileSync(storyFile, "utf8"), {
		fileName: storyFile,
		makeTitle: (userTitle) => userTitle,
	}).parse();
	const title = csf.meta?.title;
	if (!title) {
		throw new Error(`${storyFile} sets no title, which its stories' screenshots are named by.`);
	}
	return { title, stories: csf.stories };
}

/**
 * The story files in sections that take no screenshots, as paths from this package with forward
 * slashes, which is how Vitest's `exclude` matches them. The glob is `stories` in
 * `.storybook/main.ts`.
 */
function storyFilesNotCaptured(): string[] {
	return globSync("src/**/*.stories.tsx", { cwd: PACKAGE_DIRECTORY })
		.filter((file) => {
			const [section] = readStoryFile(resolve(PACKAGE_DIRECTORY, file)).title.split("/");
			return section === undefined || !SCREENSHOT_SECTIONS.includes(section);
		})
		.map((file) => file.replaceAll("\\", "/"));
}

/** Whether a run ran every story file the project has, rather than some a filter picked. */
async function everyStoryFileRan(testModules: readonly TestModule[]): Promise<boolean> {
	const [firstModule] = testModules;
	if (firstModule === undefined) return false;
	const { testFiles } = await firstModule.project.globTestFiles();
	return testModules.length >= testFiles.length;
}

// A missing test or a missing capture hook leaves no result to count. Use the story file
// as the list of what should have run, in both the base and the comparison.
function* storyResults(testModules: readonly TestModule[]) {
	for (const testModule of testModules) {
		const { title, stories } = readStoryFile(testModule.moduleId);
		const tests = new Map(
			Array.from(testModule.children.allTests(), (test) => [test.meta().storyId, test] as const),
		);
		for (const { id: storyId, name } of stories) {
			const test = tests.get(storyId);
			const story = { title, story: test?.name ?? name, storyId };
			const screenshots = test?.result().state === "passed" ? test.meta().screenshots : undefined;
			yield {
				story,
				screenshots: hasCompleteScreenshots(storyId, screenshots) ? screenshots : undefined,
			};
		}
	}
}

/**
 * Removes, at the end of a drawing, each screenshot in the folder that wasn't drawn, as its story
 * was renamed or removed, left the covered sections or is now skipped, so the folder holds only
 * this commit's. Only after a run of every story file in which every story passed: a run of some
 * of them would otherwise remove all the others'. Only files named as screenshots are, such as
 * `default-dark.png`, in case the folder holds anything else.
 */
function removeUndrawnScreenshots(drawn: ReadonlySet<string>): Reporter {
	return {
		async onTestRunEnd(testModules, _unhandledErrors, reason) {
			if (reason !== "passed") return;
			for (const { story, screenshots } of storyResults(testModules)) {
				if (!screenshots)
					throw new Error(
						`Incomplete screenshots for ${story.storyId}. Expected one per theme or an explicit skip.`,
					);
			}
			if (!(await everyStoryFileRan(testModules))) {
				if (process.env.GITHUB_ACTIONS === "true")
					throw new Error("The base didn't run every covered story file.");
				return;
			}
			for (const file of readdirSync(screenshotDirectory, { recursive: true, encoding: "utf8" })) {
				const path = resolve(screenshotDirectory, file);
				const named = THEMES.some((theme) => path.endsWith(`-${theme}.png`));
				if (named && !drawn.has(path)) rmSync(path);
			}
		},
	};
}

/**
 * Writes what a comparison found to {@link COMPARISON_FILE} in the comparison's folder, from what
 * `screenshots.ts` recorded on each story's test, for CI and `scripts/screenshot-report.ts`.
 */
function writeComparison(): Reporter {
	return {
		onTestRunStart() {
			rmSync(comparisonDirectory, { recursive: true, force: true });
		},
		async onTestRunEnd(testModules, _unhandledErrors, reason) {
			if (reason === "interrupted") return;
			const comparison = await readComparison(testModules, reason === "passed");
			mkdirSync(comparisonDirectory, { recursive: true });
			const file = resolve(comparisonDirectory, COMPARISON_FILE);
			writeFileSync(file, `${JSON.stringify(comparison, null, "\t")}\n`);
			console.log(
				`\nScreenshots: ${comparison.changed.length} changed, ${comparison.added.length} new, ${comparison.removed.length} removed, ${comparison.unchanged} unchanged, ${comparison.skipped.length} stories skipped. Written to ${relative(PACKAGE_DIRECTORY, file)}${differenceCount(comparison) > 0 ? "; `node scripts/screenshot-report.ts` shows them side by side." : "."}`,
			);
		},
	};
}

async function readComparison(
	testModules: readonly TestModule[],
	passed: boolean,
): Promise<ScreenshotComparison> {
	const comparison: ScreenshotComparison = {
		referenceDirectory: screenshotDirectory,
		passed,
		failedStories: [],
		unchanged: 0,
		changed: [],
		added: [],
		removed: [],
		skipped: [],
	};
	/** The screenshots of every story that ran, whether or not they were captured. */
	const storyScreenshots = new Set<string>();
	for (const { story, screenshots } of storyResults(testModules)) {
		for (const theme of THEMES) {
			storyScreenshots.add(screenshotName(story.title, `${nameInStoryId(story.storyId)}-${theme}`));
		}
		if (!screenshots) {
			comparison.passed = false;
			comparison.failedStories.push(story);
			continue;
		}
		if ("skipped" in screenshots) {
			comparison.skipped.push({ ...story, reason: screenshots.skipped });
			continue;
		}
		for (const { name: captured, theme, outcome } of screenshots.captures) {
			const name = screenshotName(story.title, captured);
			if (outcome === "unchanged") {
				comparison.unchanged += 1;
			} else if (outcome === "changed") {
				const diff = comparisonImagePath(`${name}-diff`);
				comparison.changed.push({
					...story,
					theme,
					reference: screenshotPath(name),
					actual: comparisonImagePath(`${name}-actual`),
					diff: existsSync(diff) ? diff : undefined,
				});
			} else {
				comparison.added.push({
					...story,
					theme,
					actual: comparisonImagePath(`${name}-reference`),
				});
			}
		}
	}
	if (storyScreenshots.size === 0) comparison.passed = false;
	if (await everyStoryFileRan(testModules)) {
		comparison.removed = readdirSync(screenshotDirectory, { recursive: true, encoding: "utf8" })
			.filter((file) => file.endsWith(".png"))
			.map((file) => ({
				name: file.slice(0, -".png".length).replaceAll("\\", "/"),
				reference: resolve(screenshotDirectory, file),
			}))
			.filter(({ name }) => !storyScreenshots.has(name))
			.sort((a, b) => a.name.localeCompare(b.name));
	} else if (process.env.GITHUB_ACTIONS === "true") {
		comparison.passed = false;
	}
	return comparison;
}
