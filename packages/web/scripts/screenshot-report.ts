// Writes a story screenshot comparison as one HTML page to review it in, beside the comparison's
// file: each changed story's screenshot from the reference commit, from this one, and their
// difference, side by side, then the new and removed ones. Every image is in the page itself, so
// it's one file to keep or send, and it loads nothing else. It writes nothing when nothing
// differs. Run after `STORY_SCREENSHOTS=compare bun run test:storybook`:
//
//   node scripts/screenshot-report.ts
//
// See "Screenshots" in CONTRIBUTING.md.
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import {
	type AddedScreenshot,
	type CapturedTheme,
	type ChangedScreenshot,
	COMPARISON_DIRECTORY,
	COMPARISON_FILE,
	differenceCount,
	type RemovedScreenshot,
	type ScreenshotComparison,
	type StoryName,
	THEMES,
} from "../.storybook/screenshot-outcomes.ts";

/** Up to this many changed stories, every title starts open; past it, all start closed. */
const OPEN_TITLES_UP_TO_STORIES = 12;

function reportPage(comparison: ScreenshotComparison): string {
	const changedStories = new Set(comparison.changed.map(({ storyId }) => storyId)).size;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Screenshot changes</title>
<style>${STYLE}</style>
</head>
<body>
<header>
<h1>Screenshot changes</h1>
<p>${escapeHtml(countsSentence(comparison))}</p>
${comparison.passed ? "" : failedStoriesNote(comparison.failedStories)}
<nav>
<a href="#changed">Changed</a> · <a href="#new">New</a> · <a href="#removed">Removed</a> · <a href="#skipped">Skipped</a>
<button type="button" data-open-all>Open all</button>
<button type="button" data-close-all>Close all</button>
</nav>
</header>
<main>
<section id="changed">
<h2>Changed (${comparison.changed.length})</h2>
<p>Each row shows the reference screenshot, this one, and their difference, in which changed pixels are red. Select an image to see it at full size.</p>
${byTitle(comparison.changed)
	.map(([title, screenshots]) =>
		titleGroup(title, screenshots, changedStories <= OPEN_TITLES_UP_TO_STORIES, changedStory),
	)
	.join("\n")}
</section>
<section id="new">
<h2>New (${comparison.added.length})</h2>
<p>Stories with no reference screenshot of their name: new, renamed, or newly covered.</p>
${byTitle(comparison.added)
	.map(([title, screenshots]) => titleGroup(title, screenshots, false, addedStory))
	.join("\n")}
</section>
<section id="removed">
<h2>Removed (${comparison.removed.length})</h2>
<p>Reference screenshots with no story of their name now: removed, renamed, or no longer covered.</p>
${removedGroups(comparison.removed)}
</section>
<section id="skipped">
<h2>Skipped (${comparison.skipped.length})</h2>
${skippedList(comparison.skipped)}
</section>
</main>
<dialog id="full-size" aria-label="Full-size screenshot">
<form method="dialog"><button>Close</button></form>
<img alt="">
</dialog>
<script>${SCRIPT}</script>
</body>
</html>
`;
}

function countsSentence(comparison: ScreenshotComparison): string {
	return `${comparison.changed.length} changed, ${comparison.added.length} new and ${comparison.removed.length} removed screenshots, ${comparison.unchanged} unchanged, and ${storiesSkipped(comparison)}.`;
}

function storiesSkipped({ skipped }: ScreenshotComparison): string {
	return `${skipped.length} ${skipped.length === 1 ? "story" : "stories"} skipped`;
}

function failedStoriesNote(failed: readonly StoryName[]): string {
	const stories = failed.map((story) => `<li>${escapeHtml(`${story.title}: ${story.story}`)}</li>`);
	return `<div class="warning"><p>The comparison is incomplete. Check the run for failed tests or missing screenshots.</p><ul>${stories.join("")}</ul></div>`;
}

/** Screenshots grouped by their story's title, titles and stories in order. */
function byTitle<Screenshot extends StoryName & { theme: CapturedTheme }>(
	screenshots: readonly Screenshot[],
): [string, Screenshot[]][] {
	const groups = new Map<string, Screenshot[]>();
	const sorted = [...screenshots].sort(
		(a, b) =>
			a.title.localeCompare(b.title) ||
			a.story.localeCompare(b.story) ||
			THEMES.indexOf(a.theme) - THEMES.indexOf(b.theme),
	);
	for (const screenshot of sorted) {
		groups.set(screenshot.title, [...(groups.get(screenshot.title) ?? []), screenshot]);
	}
	return [...groups];
}

/** A title's stories, in a group that starts open or closed, each story drawn by `story`. */
function titleGroup<Screenshot extends StoryName>(
	title: string,
	screenshots: readonly Screenshot[],
	open: boolean,
	story: (themes: readonly Screenshot[]) => string,
): string {
	const stories = new Map<string, Screenshot[]>();
	for (const screenshot of screenshots) {
		stories.set(screenshot.storyId, [...(stories.get(screenshot.storyId) ?? []), screenshot]);
	}
	return `<details${open ? " open" : ""}>
<summary><span class="title">${escapeHtml(title)}</span> <span class="count">${stories.size} ${stories.size === 1 ? "story" : "stories"}</span></summary>
${[...stories.values()].map(story).join("\n")}
</details>`;
}

function changedStory(themes: readonly ChangedScreenshot[]): string {
	const [first] = themes;
	if (first === undefined) return "";
	const rows = themes.map(
		(screenshot) => `<div class="row three">
<span class="theme">${escapeHtml(screenshot.theme)}</span>
${figure(screenshot.reference, "Reference", `${first.story}, ${screenshot.theme}, reference`)}
${figure(screenshot.actual, "This change", `${first.story}, ${screenshot.theme}, this change`)}
${
	screenshot.diff === undefined
		? `<figure class="missing"><p>No difference image: the two screenshots are different sizes.</p><figcaption>Difference</figcaption></figure>`
		: figure(screenshot.diff, "Difference", `${first.story}, ${screenshot.theme}, difference`)
}
</div>`,
	);
	return `<article><h3>${escapeHtml(first.story)}</h3>\n${rows.join("\n")}</article>`;
}

function addedStory(themes: readonly AddedScreenshot[]): string {
	const [first] = themes;
	if (first === undefined) return "";
	const figures = themes.map((screenshot) =>
		figure(screenshot.actual, screenshot.theme, `${first.story}, ${screenshot.theme}`),
	);
	return `<article><h3>${escapeHtml(first.story)}</h3>\n<div class="row two">${figures.join("\n")}</div></article>`;
}

/** Removed screenshots, grouped by their folder: their story is gone, and so is its title. */
function removedGroups(removed: readonly RemovedScreenshot[]): string {
	const folders = new Map<string, RemovedScreenshot[]>();
	for (const screenshot of removed) {
		const folder = screenshot.name.slice(0, screenshot.name.lastIndexOf("/"));
		folders.set(folder, [...(folders.get(folder) ?? []), screenshot]);
	}
	return [...folders]
		.map(
			([folder, screenshots]) => `<details>
<summary><span class="title">${escapeHtml(folder)}</span> <span class="count">${screenshots.length} ${screenshots.length === 1 ? "screenshot" : "screenshots"}</span></summary>
<div class="row two">${screenshots
				.map((screenshot) => {
					const file = screenshot.name.slice(folder.length + 1);
					return figure(screenshot.reference, file, screenshot.name);
				})
				.join("\n")}</div>
</details>`,
		)
		.join("\n");
}

function skippedList(skipped: ScreenshotComparison["skipped"]): string {
	if (skipped.length === 0) return "<p>None.</p>";
	const rows = skipped.map(
		(story) =>
			`<tr><td>${escapeHtml(story.title)}</td><td>${escapeHtml(story.story)}</td><td>${escapeHtml(story.reason)}</td></tr>`,
	);
	return `<table><thead><tr><th>Title</th><th>Story</th><th>Why</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

/**
 * An image, embedded as a data URI. It loads lazily, and its size is read from the PNG's header
 * so the page doesn't move as images arrive.
 */
function figure(path: string, caption: string, description: string): string {
	if (!existsSync(path)) {
		return `<figure class="missing"><p>Missing: ${escapeHtml(path)}</p><figcaption>${escapeHtml(caption)}</figcaption></figure>`;
	}
	const png = readFileSync(path);
	// A PNG's header chunk starts 16 bytes in, with its width and then its height.
	const width = png.readUInt32BE(16);
	const height = png.readUInt32BE(20);
	return `<figure><img src="data:image/png;base64,${png.toString("base64")}" width="${width}" height="${height}" loading="lazy" decoding="async" alt="${escapeHtml(description)}"><figcaption>${escapeHtml(caption)}</figcaption></figure>`;
}

function escapeHtml(text: string): string {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

const STYLE = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.45; }
body { margin: 0 auto; padding: 1.5rem; max-width: 120rem; }
header { position: sticky; top: 0; z-index: 1; padding-block: 0.5rem; background: Canvas; border-bottom: 1px solid color-mix(in srgb, CanvasText 15%, transparent); }
h1 { margin: 0 0 0.25rem; font-size: 1.5rem; }
h2 { margin-top: 2rem; }
h3 { margin: 1rem 0 0.5rem; font-size: 1rem; }
nav { display: flex; flex-wrap: wrap; gap: 0.75rem; align-items: center; }
nav button { margin-inline-start: auto; }
nav button + button { margin-inline-start: 0; }
details { margin-block: 0.5rem; border: 1px solid color-mix(in srgb, CanvasText 15%, transparent); border-radius: 0.5rem; padding: 0.5rem 1rem; }
summary { cursor: pointer; }
.title { font-weight: 600; }
.count { opacity: 0.7; }
.row { display: grid; gap: 0.75rem; align-items: start; margin-block: 0.5rem; }
.row.three { grid-template-columns: 4rem repeat(3, minmax(0, 1fr)); }
.row.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.theme { text-transform: capitalize; padding-top: 0.25rem; }
figure { margin: 0; }
figure img { display: block; width: 100%; height: auto; cursor: zoom-in; border: 1px solid color-mix(in srgb, CanvasText 20%, transparent); }
figcaption { font-size: 0.875rem; opacity: 0.8; }
.missing p { margin: 0; padding: 1rem; border: 1px dashed color-mix(in srgb, CanvasText 30%, transparent); }
.warning { padding: 0.5rem 1rem; border-radius: 0.5rem; background: color-mix(in srgb, orange 25%, Canvas); }
table { border-collapse: collapse; }
th, td { text-align: left; padding: 0.25rem 0.75rem 0.25rem 0; vertical-align: top; }
dialog { max-width: 95vw; max-height: 95vh; padding: 0.5rem; }
dialog img { display: block; max-width: none; }
`;

/** Opens an image at full size, and opens or closes every group at once. */
const SCRIPT = `
const dialog = document.getElementById("full-size");
const fullSize = dialog.querySelector("img");
document.addEventListener("click", (event) => {
	const image = event.target.closest("figure img");
	if (image) {
		fullSize.src = image.src;
		fullSize.alt = image.alt;
		dialog.showModal();
	} else if (event.target === dialog) {
		dialog.close();
	} else if (event.target.matches("[data-open-all], [data-close-all]")) {
		const open = event.target.matches("[data-open-all]");
		for (const group of document.querySelectorAll("details")) group.open = open;
	}
});
`;

writeReport(resolve(import.meta.dirname, "..", COMPARISON_DIRECTORY));

/** Writes the report for the comparison in `directory`, or removes an old one if nothing differs. */
function writeReport(directory: string): void {
	const comparisonFile = resolve(directory, COMPARISON_FILE);
	const reportFile = resolve(directory, "screenshot-changes.html");
	rmSync(reportFile, { force: true });
	if (!existsSync(comparisonFile)) {
		console.log(
			"There's no comparison to report. Run the stories with STORY_SCREENSHOTS=compare first.",
		);
		return;
	}
	const comparison: ScreenshotComparison = JSON.parse(readFileSync(comparisonFile, "utf8"));
	if (differenceCount(comparison) === 0) {
		console.log("No screenshot differs from its reference, so there's no report to write.");
		return;
	}
	writeFileSync(reportFile, reportPage(comparison));
	console.log(`Wrote the report to ${relative(process.cwd(), reportFile)}.`);
}
