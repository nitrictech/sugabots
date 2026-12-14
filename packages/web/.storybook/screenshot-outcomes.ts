// What the story tests find when they take screenshots. The hook that takes them (screenshots.ts,
// in the browser) records each story's outcome on its test, and vitest.config.ts collects them
// into one comparison file, which scripts/screenshot-report.ts and, in CI,
// .github/scripts/screenshot-summary.ts report. See "Screenshots" in CONTRIBUTING.md.

/** Each covered story is captured in both of the app's themes, in this order. */
export const THEMES = ["dark", "light"] as const;
export type CapturedTheme = (typeof THEMES)[number];

/**
 * Where a comparison's files go, from `packages/web`: the comparison itself, the captures that
 * differ from their reference and the images of their differences, and the report.
 */
export const COMPARISON_DIRECTORY = ".vitest/screenshot-comparison";
/** The comparison file read by the report and the job summary. */
export const COMPARISON_FILE = "screenshot-comparison.json";

/**
 * The part of a story's id that names the story within its title, such as `outline` in
 * `primitives-button-shadcn-examples--outline`, which its captures are named by.
 */
export function nameInStoryId(storyId: string): string {
	return storyId.slice(storyId.indexOf("--") + "--".length);
}

/** One of a story's captures, named as the screenshot it's compared with, such as `outline-dark`. */
export interface StoryCapture {
	name: string;
	theme: CapturedTheme;
	/** How it compared with the reference screenshot of its name. */
	outcome: "unchanged" | "changed" | "new";
}

/** What a covered story's test records once it has passed: its captures, or why it took none. */
export type StoryScreenshots = { skipped: string } | { captures: StoryCapture[] };

/** Each story needs one capture of its own per theme, or a reason for skipping it. */
export function hasCompleteScreenshots(
	storyId: string,
	screenshots: StoryScreenshots | undefined,
): screenshots is StoryScreenshots {
	if (!screenshots) return false;
	if ("skipped" in screenshots) return screenshots.skipped.trim() !== "";
	const { captures } = screenshots;
	return (
		captures.length === THEMES.length &&
		THEMES.every((theme) =>
			captures.some(
				(capture) =>
					capture.theme === theme && capture.name === `${nameInStoryId(storyId)}-${theme}`,
			),
		)
	);
}

declare module "vitest" {
	interface TaskMeta {
		/** The id of the story a test runs, set by Storybook's Vitest addon. */
		storyId?: string;
		/** Set by screenshots.ts for a covered story that passed. */
		screenshots?: StoryScreenshots;
	}
}

/** A story, as Storybook shows it. */
export interface StoryName {
	/** Its title, such as `Primitives/Button/shadcn examples`. */
	title: string;
	/** Its name, such as `Outline`. */
	story: string;
	storyId: string;
}

/** A capture that differs from its reference. Each is an image's absolute path. */
export interface ChangedScreenshot extends StoryName {
	theme: CapturedTheme;
	reference: string;
	actual: string;
	/** Missing when the two are different sizes, which pixelmatch can't compare. */
	diff?: string;
}

/** A capture with no reference of its name: a new story, or one renamed or newly covered. */
export interface AddedScreenshot extends StoryName {
	theme: CapturedTheme;
	actual: string;
}

/** A reference with no story of its name now: a story removed, renamed or no longer covered. */
export interface RemovedScreenshot {
	/** Its path in the reference folder without `.png`, such as `primitives/button/old-dark`. */
	name: string;
	reference: string;
}

/** What a run in `compare` mode found, written by vitest.config.ts as {@link COMPARISON_FILE}. */
export interface ScreenshotComparison {
	/** The folder the reference screenshots were read from. */
	referenceDirectory: string;
	/** True when the tests passed and each covered story was captured or explicitly skipped. */
	passed: boolean;
	/** Stories whose tests failed or whose captures were incomplete. */
	failedStories: StoryName[];
	/** How many captures matched their reference. */
	unchanged: number;
	changed: ChangedScreenshot[];
	added: AddedScreenshot[];
	/** Empty when only some story files ran, as any reference would then seem to have no story. */
	removed: RemovedScreenshot[];
	/** The covered stories left out, with why. */
	skipped: (StoryName & { reason: string })[];
}

/** How many screenshots differ from the reference ones in any way. */
export function differenceCount(comparison: ScreenshotComparison): number {
	return comparison.changed.length + comparison.added.length + comparison.removed.length;
}
