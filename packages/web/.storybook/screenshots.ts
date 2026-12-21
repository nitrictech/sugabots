// The story tests' screenshots. Once a story in a covered section passes, it's captured in the
// dark and light themes, and each capture is compared with the reference screenshot of its name,
// or drawn as one. vitest.config.ts loads this file only when STORY_SCREENSHOTS is set, and
// Storybook itself never does, so viewing a story takes none. See "Screenshots" in CONTRIBUTING.md.
import { sanitize } from "storybook/internal/csf";
import type { ComposedStoryFn, Parameters } from "storybook/internal/types";
import { afterEach, expect } from "vitest";
import { page } from "vitest/browser";
import { applyTheme } from "@/lib/theme.ts";
import {
	type CapturedTheme,
	nameInStoryId,
	type StoryCapture,
	THEMES,
} from "./screenshot-outcomes.ts";
import { SCREENSHOT_SECTIONS } from "./screenshot-sections.ts";
import { waitForStillness } from "./stillness.ts";

/**
 * How long a story's captures may take: two, each allowed 15 seconds to settle by
 * vitest.config.ts, and the wait after switching theme. Vitest's own limit for a hook is 10.
 */
const CAPTURES_TIMEOUT_MS = 40_000;

declare module "vitest" {
	interface TestContext {
		/** The story a test runs, set by Storybook's Vitest addon. */
		story?: ComposedStoryFn;
	}
}

const coveredIdPrefixes = SCREENSHOT_SECTIONS.map((section) => `${sanitize(section)}-`);

afterEach(async ({ task, story }) => {
	// A failing story already says what's wrong, and a skipped one has nothing to show.
	if (task.result?.state !== "pass" || story === undefined) return;
	const storyId = task.meta.storyId;
	if (storyId === undefined || !coveredIdPrefixes.some((prefix) => storyId.startsWith(prefix))) {
		return;
	}
	const reason = skipReason(story.parameters);
	if (reason !== undefined) {
		task.meta.screenshots = { skipped: reason };
		return;
	}

	// vitest.config.ts puts the captures in a folder for each segment of the story's title.
	const nameInId = nameInStoryId(storyId);
	// The preview's own hook has already waited for the story to be still in its own theme.
	const { lightTheme, darkTheme } = story.globals;
	const ownTheme: CapturedTheme = document.documentElement.classList.contains("dark")
		? "dark"
		: "light";
	let shownTheme = ownTheme;
	const captures: StoryCapture[] = [];
	try {
		for (const theme of THEMES) {
			if (theme !== shownTheme) {
				applyTheme({ mode: theme, lightTheme, darkTheme });
				shownTheme = theme;
				await waitForStillness({
					after: `switching to the ${theme} theme`,
					reader: "its screenshot",
				});
			}
			// The app's fonts load as text first uses them, so a capture could otherwise catch a fallback.
			await document.fonts.ready;
			const name = `${nameInId}-${theme}`;
			captures.push({ name, theme, outcome: await compareScreenshot(name) });
		}
	} finally {
		if (shownTheme !== ownTheme) applyTheme({ mode: ownTheme, lightTheme, darkTheme });
	}
	task.meta.screenshots = { captures };
}, CAPTURES_TIMEOUT_MS);

/**
 * Captures the page as `name` and compares it with the reference of that name, or, when drawing,
 * writes it as one. Animations, transitions and the text caret are turned off for the capture by
 * the options in vitest.config.ts, which also says where the reference is.
 *
 * A capture that differs from its reference, or has none, doesn't fail the story: the comparison
 * records it for review, and the story's own test stays about the story. A page that never holds
 * still long enough to be captured does fail it.
 */
async function compareScreenshot(name: string): Promise<StoryCapture["outcome"]> {
	try {
		await expect(page).toMatchScreenshot(name);
		return "unchanged";
	} catch (error) {
		const outcome = screenshotMatchOutcome(error);
		if (outcome === "mismatch") return "changed";
		if (outcome === "missing-reference") return "new";
		if (outcome === "unstable-screenshot") {
			throw new Error(
				`${error instanceof Error ? error.message : String(error)} The story kept changing, so two captures in a row never matched. Make it hold still, or leave its screenshots out with \`parameters: { screenshot: { skip: "why" } }\`: see "Screenshots" in CONTRIBUTING.md.`,
				{ cause: error },
			);
		}
		throw error;
	}
}

/**
 * Why Vitest's `toMatchScreenshot` failed, such as `mismatch`, `missing-reference` or
 * `unstable-screenshot`. The matcher returns it as its result's `meta.outcome`, which Vitest puts
 * on the error it throws.
 */
function screenshotMatchOutcome(error: unknown): unknown {
	if (typeof error !== "object" || error === null || !("__vitest_error_context__" in error)) {
		return undefined;
	}
	const context = error.__vitest_error_context__;
	if (typeof context !== "object" || context === null || !("meta" in context)) return undefined;
	const { meta } = context;
	return typeof meta === "object" && meta !== null && "outcome" in meta ? meta.outcome : undefined;
}

/**
 * Why a story isn't captured, from `parameters: { screenshot: { skip: "why" } }`, for a story
 * that doesn't look the same on every run even with animation off. A skip without a reason
 * fails the story, so every story left out says why.
 */
function skipReason(parameters: Parameters): string | undefined {
	const skip: unknown = parameters.screenshot?.skip;
	if (skip === undefined) return undefined;
	if (typeof skip === "string" && skip.trim() !== "") return skip;
	throw new Error("A story's `screenshot.skip` parameter must say why its screenshot isn't taken.");
}
