import {
	type ListedFileVersion,
	type ListedUpload,
	type ListedWrittenFile,
	MARKDOWN_FILE_KIND,
	MAX_ATTACHMENT_BYTES,
	type ToolCallPart,
	type WrittenFile,
} from "@sugabots/contracts";
import { PAGE_CONTENT_POLICY } from "@sugabots/contracts/file-pages";
import { Forbidden, NotFound } from "@sugabots/contracts/http";
import { suggestionId } from "@sugabots/contracts/live-document";
import { documentFromMarkdown, liveDocumentSchema } from "@sugabots/contracts/live-document-text";
import { userText } from "@sugabots/errors";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Node } from "@tiptap/pm/model";
import { delay, HttpResponse, http } from "msw";
import { type ReactNode, useEffect, useState } from "react";
import { expect, fn, screen, spyOn, type UserEventObject, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { matchesMedia, SIDE_BY_SIDE } from "@/lib/media.ts";
import { SessionContext } from "@/lib/session.ts";
import { SuggestionAuthor, useWorkspaceSuggestionAuthors } from "@/lib/suggestion-author.ts";
import { OwnerPageCrumb } from "@/shell/BotCrumb.tsx";
import {
	accountManager,
	growthDesk,
	revenue,
	storyBots,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	StoryApp,
	storyMember,
	storyMessage,
	storyProjectChatDetails,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import {
	chartImageHandler,
	DECK_FILE_ID,
	deckOf,
	GOALS,
	membersAndBots,
	PIPELINE,
	QUOTE,
	TITLE,
	withBotSuggestion,
} from "./deck-story.test-support.ts";
import { type FileAsWritten, FileCards, FileCardView } from "./FileCards.tsx";
import { FileEditorStageView, FileListView, FileStageView } from "./Files.tsx";
import { useFileChat } from "./file-chat.ts";
import {
	BUSY_EARLIER_COUNT,
	BUSY_TODAY_COUNT,
	BUSY_YESTERDAY_COUNT,
	busyNow,
	busyProjectFiles,
} from "./file-list-story.test-support.ts";
import { PagesFromContentOrigin } from "./HtmlFrame.tsx";
import { LiveFileEditor } from "./LiveFileEditor.tsx";
import { useHeldLiveDocument } from "./live-document-story.test-support.ts";

const now = new Date("2026-10-01T09:30:00.000Z");
const writer = { botId: growthDesk.id, name: growthDesk.name };

const plan: ListedWrittenFile = {
	id: "0199a3a0-0000-7000-8000-0000000000f1",
	chatId: "0199a3a0-0000-7000-8000-0000000000e1",
	kind: "markdown",
	title: "Q4 outreach plan",
	version: 3,
	createdBy: writer,
	createdAt: "2026-09-29T07:00:00.000Z",
	updatedAt: "2026-10-01T08:10:00.000Z",
};

const dashboard: ListedWrittenFile = {
	id: "0199a3a0-0000-7000-8000-0000000000f2",
	chatId: "0199a3a0-0000-7000-8000-0000000000e1",
	kind: "html",
	title: "Pipeline by stage",
	version: 1,
	createdBy: null,
	createdAt: "2026-09-24T12:00:00.000Z",
	updatedAt: "2026-09-24T12:00:00.000Z",
};

/** A deck Growth Desk made, edited since: the newest change in the project. */
const deck: ListedWrittenFile = {
	id: DECK_FILE_ID,
	chatId: "0199a3a0-0000-7000-8000-0000000000e1",
	kind: "slides",
	title: "Q4 outreach review",
	version: 2,
	createdBy: writer,
	createdAt: "2026-09-30T15:00:00.000Z",
	updatedAt: "2026-10-01T08:40:00.000Z",
};

/** The review as its HTML keeps it: five slides of five layouts, one of them a chart. */
const deckContent = [TITLE, GOALS, PIPELINE, membersAndBots(), QUOTE].join("");

const brief: ListedUpload = {
	id: "0199a3a0-0000-7000-8000-0000000000f4",
	chatId: "0199a3a0-0000-7000-8000-0000000000e1",
	kind: "upload",
	title: "Account list.csv",
	version: 1,
	original: { name: "Account list.csv", contentType: "text/csv", size: 48_200 },
	createdBy: { memberId: storyMember.id, name: "Kim Lee" },
	createdAt: "2026-09-30T09:30:00.000Z",
	updatedAt: "2026-09-30T09:30:00.000Z",
};

const versions: ListedFileVersion[] = [
	{ number: 3, author: writer, createdAt: "2026-10-01T08:10:00.000Z" },
	{ number: 2, author: writer, createdAt: "2026-09-30T15:00:00.000Z" },
	{ number: 1, author: writer, createdAt: "2026-09-29T07:00:00.000Z" },
];

const planContent = `# Q4 outreach plan

## Goals

- Book 40 discovery calls with mid-market accounts.
- Reactivate the 12 stalled Proposal-stage deals.

## Risks

| Risk | Owner |
| --- | --- |
| Holiday slowdown in December | Growth Desk |
| Pricing page still in review | Kim |
`;

const atVersion = (summary: ListedWrittenFile, number: number, content: string): WrittenFile => ({
	...summary,
	content,
	shownVersion: versions.find((version) => version.number === number) ?? {
		number,
		author: summary.createdBy,
		createdAt: summary.createdAt,
	},
});

const pageContent = `<!doctype html>
<html><head><style>body{font:16px system-ui;margin:24px} .bar{background:#6b5cff;height:18px;margin:6px 0}</style></head>
<body><h2>Pipeline by stage</h2>
<div class="bar" style="width:80%"></div><div class="bar" style="width:55%"></div><div class="bar" style="width:20%"></div>
<script>document.body.insertAdjacentHTML("beforeend", "<p id=ran>Drawn by the page's own script.</p>")</script>
</body></html>`;

const meta = preview.meta({
	title: "Views/Files",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	// The workspace's answers, for the counts and lists around the files.
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	decorators: [
		(Story) => (
			<QueryPreview>
				<div className="flex h-screen min-w-0">
					<Story />
				</div>
			</QueryPreview>
		),
	],
});

const createFile = fn();
const renameFile = fn<(name: string) => void>();
const newFile = { create: createFile };

/** The breadcrumb above the files also has a list of its own. */
function fileRows(canvas: ReturnType<typeof within>): HTMLElement[] {
	return canvas.queryAllByRole("listitem").filter((row: HTMLElement) => !row.closest("nav"));
}

/**
 * A project's files grouped by when they last changed. Files a bot wrote
 * open in the editor and show their kind, version and author. Attachments
 * show their size and who sent them.
 */
export const List = meta.story({
	render: () => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan, brief, dashboard]}
			now={now}
			newFile={newFile}
		/>
	),
	play: async ({ canvas, userEvent }) => {
		const title = canvas.getByRole("heading", { level: 1, name: "Files" });
		await expect(title.closest("header")).toBeNull();
		const action = canvas.getByRole("button", { name: "New file" });
		const filter = canvas.getByRole("searchbox", { name: "Filter files" });
		await expect(title.getBoundingClientRect().left).toBeCloseTo(
			canvas.getByRole("group", { name: "List controls" }).getBoundingClientRect().left,
			0,
		);
		await expect(title.getBoundingClientRect().bottom).toBeLessThan(
			filter.getBoundingClientRect().top,
		);
		await expect(action.getBoundingClientRect().top).toBeCloseTo(
			filter.getBoundingClientRect().top,
			0,
		);
		const today = canvas.getByRole("list", { name: "Today" });
		await expect(action.getBoundingClientRect().right).toBeCloseTo(
			today.getBoundingClientRect().right,
			0,
		);
		// The row link covers the icon and time but leaves File actions clickable.
		function hitAtCenter(target: Element) {
			const { x, y, width, height } = target.getBoundingClientRect();
			return target.ownerDocument.elementFromPoint(x + width / 2, y + height / 2);
		}
		for (const row of fileRows(canvas)) {
			const link = within(row).getByRole("link");
			const icon = row.querySelector("svg");
			if (!icon) throw new Error("Missing file icon");
			for (const target of [icon, within(row).getByRole("time")]) {
				await expect(link).toContainElement(target);
				await expect(hitAtCenter(target)?.closest("a")).toBe(link);
			}
			const actions = within(row).getByRole("button", { name: /File actions for/ });
			await expect(hitAtCenter(actions)?.closest("button")).toBe(actions);
		}
		await userEvent.click(filter);
		await userEvent.tab();
		await expect(action).toHaveFocus();
		await userEvent.tab();
		await expect(canvas.getByRole("link", { name: /Q4 outreach review/ })).toHaveFocus();
		await userEvent.tab();
		await expect(
			canvas.getByRole("button", { name: `File actions for ${deck.title}` }),
		).toHaveFocus();
		await userEvent.click(action);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Document" }));
		await expect(createFile).toHaveBeenCalledWith("markdown");
		const opened = canvas.getByRole("link", { name: /Q4 outreach plan/ });
		await expect(opened).toHaveAttribute("href", expect.stringContaining(`/files/${plan.id}`));
		await expect(opened).toHaveTextContent("Document v3 Growth Desk");
		const review = canvas.getByRole("link", { name: /Q4 outreach review/ });
		await expect(review).toHaveTextContent("Slides v2 Growth Desk");
		await expect(review).toHaveAttribute("href", expect.stringContaining(`/files/${deck.id}`));
		const sent = canvas.getByRole("link", { name: /Account list\.csv/ });
		await expect(sent).toHaveTextContent("47 KB Kim Lee");
		await expect(sent).toHaveAttribute("href", expect.stringContaining(`/files/${brief.id}`));
		const pipeline = canvas.getByRole("link", { name: /Pipeline by stage/ });
		await expect(within(pipeline).getByText("A removed bot")).toBeVisible();
	},
});

function dragFiles(target: Element, event: "dragenter" | "drop", ...files: File[]) {
	const dataTransfer = new DataTransfer();
	for (const file of files) dataTransfer.items.add(file);
	target.dispatchEvent(new DragEvent(event, { dataTransfer, bubbles: true, cancelable: true }));
}

/** Dragging over a row identifies the destination for the whole selection. */
export const DroppingFilesAndFolders = meta.story({
	render: List.input.render,
	play: async ({ canvas }) => {
		const row = canvas.getByRole("link", { name: /Q4 outreach review/ });
		dragFiles(row, "dragenter", new File(["%PDF"], "Brief.pdf", { type: "application/pdf" }));
		await expect(
			await canvas.findByText(`Drop files and folders into ${revenue.name}`),
		).toBeVisible();
		await expect(canvas.getByText("Up to 30 MB per file")).toBeVisible();
	},
});

const revenueUrl = `${import.meta.env.VITE_API_URL}/projects/${revenue.id}`;

function uploadHandlers(uploads = new Map<string, ListedUpload["original"]>()) {
	return [
		http.post(`${revenueUrl}/uploads`, async ({ request }) => {
			const query = new URL(request.url).searchParams;
			const original = {
				name: query.get("name") ?? "",
				contentType: query.get("type") ?? "application/octet-stream",
				size: (await request.blob()).size,
			};
			const id = `0199a3a0-0000-7000-8000-${String(uploads.size + 1).padStart(12, "0")}`;
			uploads.set(id, original);
			return HttpResponse.json({ id, ...original }, { status: 201 });
		}),
		http.delete(`${revenueUrl}/uploads/:id`, () => new HttpResponse(null, { status: 204 })),
	];
}

/** A drop on the empty page saves originals and leaves the member in Files. */
export const UploadToFiles = meta.story({
	beforeEach({ msw }) {
		const uploads = new Map<string, ListedUpload["original"]>();
		const saved: ListedUpload[] = [];
		msw.use(
			http.get(`${revenueUrl}/files`, () => HttpResponse.json(saved)),
			...uploadHandlers(uploads),
			http.post(`${revenueUrl}/files`, async ({ request }) => {
				const { kind, uploadId, title } = (await request.json()) as {
					kind: string;
					uploadId: string;
					title?: string;
				};
				const original = uploads.get(uploadId);
				if (!original || kind !== "upload") return new HttpResponse(null, { status: 400 });
				saved.unshift({
					...brief,
					id: uploadId,
					chatId: null,
					title: title ?? original.name,
					original,
				});
				return HttpResponse.json({ fileId: uploadId }, { status: 201 });
			}),
		);
	},
	render: () => (
		<div className="min-w-0 flex-1">
			<StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/files`} />
		</div>
	),
	play: async ({ canvas }) => {
		const empty = await canvas.findByRole("heading", { name: `No files from ${revenue.name} yet` });
		dragFiles(
			empty,
			"drop",
			new File(["%PDF"], "Overview.pdf", { type: "application/pdf" }),
			new File(["# Notes"], "Notes.md", { type: "text/markdown" }),
		);
		await expect(await canvas.findByRole("link", { name: /Overview\.pdf/ })).toBeVisible();
		await expect(canvas.getByRole("link", { name: /Notes\.md/ })).toBeVisible();
		await expect(canvas.getByText("Uploaded 2 files")).toBeVisible();
	},
});

/** The member can keep adding files and folders while earlier selections upload. */
export const UploadingFiles = meta.story({
	beforeEach({ msw }) {
		const project = `${import.meta.env.VITE_API_URL}/projects/${growthDesk.defaultProjectId}`;
		msw.use(http.post(`${project}/uploads`, () => delay("infinite")));
	},
	render: () => (
		<FileListView owner={{ bot: growthDesk }} files={[brief]} now={now} newFile={newFile} />
	),
	play: async ({ canvas, userEvent }) => {
		dragFiles(canvas.getByText(brief.title), "drop", new File(["data"], "Contacts.csv"));
		await expect(await canvas.findByRole("progressbar", { name: "Upload progress" })).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "New file" }));
		await expect(await screen.findByRole("menuitem", { name: "Upload files" })).toBeEnabled();
		await expect(screen.getByRole("menuitem", { name: "Upload folders" })).toBeEnabled();
		await expect(screen.getByRole("menuitem", { name: "Import" })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	},
});

/** A file that was too large doesn't stop the other files in its folder. */
export const SomeFilesTooLarge = meta.story({
	...UploadToFiles.input,
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas, userEvent }) => {
		const picker = await canvas.findByLabelText("Folders to upload");
		const list = new File(["names"], "Account list.csv");
		const video = new File([], "First call.mp4");
		Object.defineProperty(list, "webkitRelativePath", { value: "Outreach/Account list.csv" });
		Object.defineProperties(video, {
			webkitRelativePath: { value: "Outreach/Recordings/First call.mp4" },
			size: { value: MAX_ATTACHMENT_BYTES + 1 },
		});
		await userEvent.upload(picker, [list, video]);
		await expect(await canvas.findByText("Uploaded 1 file. 1 failed.")).toBeVisible();
		await expect(await canvas.findByText("Outreach/Account list.csv")).toBeVisible();
		await expect(canvas.getByText(/Outreach\/Recordings\/First call.mp4/)).toBeVisible();
	},
});

/** With only older files, the dates on the rows give all the context the list needs. */
export const OnlyOlderFiles = meta.story({
	render: () => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan, brief, dashboard]}
			now={new Date("2026-10-08T09:30:00.000Z")}
			newFile={newFile}
		/>
	),
	play: async ({ canvas }) => {
		await expect(canvas.queryByRole("heading", { level: 2 })).toBeNull();
		const rows = fileRows(canvas);
		await expect(rows).toHaveLength(4);
		for (const row of rows) {
			await expect(timeIn(row)).toBeVisible();
		}
	},
});

/** Filter by file title or attachment name in list order. Escape clears the filter. */
export const FilterFiles = meta.story({
	render: () => (
		<FileListView owner={{ project: revenue }} files={[deck, plan, brief, dashboard]} now={now} />
	),
	play: async ({ canvas, userEvent }) => {
		const filter = canvas.getByRole("searchbox", { name: "Filter files" });
		const rows = () => fileRows(canvas);
		await userEvent.type(filter, "outreach");
		await waitFor(() => expect(rows()).toHaveLength(2));
		const [first, second] = rows();
		await expect(first).toHaveTextContent(deck.title);
		await expect(second).toHaveTextContent(plan.title);
		await userEvent.clear(filter);
		await userEvent.type(filter, "account");
		await waitFor(() => expect(rows()).toHaveLength(1));
		await expect(rows()[0]).toHaveTextContent(brief.title);
		await expect(canvas.getByRole("list", { name: "Yesterday" })).toBeVisible();
		await expect(canvas.getAllByRole("heading", { level: 2 })).toHaveLength(1);
		await expect(canvas.getByRole("heading", { level: 1, name: "Files" })).toBeVisible();
		await userEvent.clear(filter);
		await userEvent.type(filter, "pipeline");
		await waitFor(() => expect(rows()).toHaveLength(1));
		await expect(rows()[0]).toHaveTextContent(dashboard.title);
		await expect(canvas.queryByRole("heading", { level: 2 })).toBeNull();
		await userEvent.keyboard("{Escape}");
		await expect(filter).toHaveValue("");
		await expect(filter).toHaveFocus();
		await waitFor(() => expect(rows()).toHaveLength(4));
		await expect(canvas.getByRole("list", { name: "Earlier" })).toBeVisible();
	},
});

/** An empty result names the filter in place of the list. */
export const FilterWithNoMatches = meta.story({
	render: () => (
		<FileListView owner={{ project: revenue }} files={[deck, plan, brief, dashboard]} now={now} />
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(canvas.getByRole("searchbox", { name: "Filter files" }), "budget");
		await expect(await canvas.findByRole("status")).toHaveTextContent("No files match “budget”");
		await expect(canvas.getByRole("heading", { level: 1, name: "Files" })).toBeVisible();
		await expect(fileRows(canvas)).toHaveLength(0);
	},
});

/** While a file is made, New file waits for it. */
export const Creating = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan]}
			now={now}
			newFile={{ ...newFile, creating: true }}
		/>
	),
	play: async ({ canvas }) => {
		const action = canvas.getByRole("button", { name: "New file" });
		await expect(action).toBeDisabled();
		await expect(action).toHaveAttribute("aria-busy", "true");
		await expect(action.closest("header")).not.toBeNull();
		const spinner = within(action).getByRole("status", { hidden: true });
		await expect(spinner.getBoundingClientRect().width).toBeGreaterThan(1);
	},
});

/** A file that couldn't be made says why above the list. */
export const CreateFailed = meta.story({
	render: () => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan]}
			now={now}
			newFile={newFile}
			createError="Choose a Word (.docx), PowerPoint (.pptx) or Markdown (.md) file."
		/>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("alert")).toHaveTextContent(
			"Choose a Word (.docx), PowerPoint (.pptx) or Markdown (.md) file.",
		);
	},
});

/** Wait for the list before choosing where to show New file. */
export const Loading = meta.story({
	render: () => (
		<FileListView owner={{ project: revenue }} files="loading" now={now} newFile={newFile} />
	),
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("status", { name: "Loading files" })).toBeVisible();
		await expect(canvas.queryByRole("heading", { level: 1 })).toBeNull();
		await expect(canvas.queryByRole("button", { name: "New file" })).toBeNull();
	},
});

/** New file is still available if the list fails to load. */
export const LoadFailed = meta.story({
	render: () => (
		<FileListView owner={{ project: revenue }} files="failed" now={now} newFile={newFile} />
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("alert")).toHaveTextContent("Couldn't load the files");
		await expect(canvas.getByRole("button", { name: "New file" })).toBeEnabled();
	},
});

const longTitle = "Renewal risks for the three largest accounts before the end of the quarter";
const longAttachment = "CustomerInterviewsWithEveryAnswerTranscribed.pdf";

/** Long titles and unbroken attachment names wrap clear of the actions on a phone. */
export const LongNamesOnAPhone = meta.story({
	render: () => (
		<FileListView
			owner={{ project: revenue }}
			files={[{ ...plan, title: longTitle }, { ...brief, title: longAttachment }, dashboard]}
			now={now}
			newFile={newFile}
		/>
	),
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas }) => {
		for (const name of [longTitle, longAttachment]) {
			const title = canvas.getByText(name);
			const actions = canvas.getByRole("button", { name: `File actions for ${name}` });
			await expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
			await expect(title.scrollHeight).toBeLessThanOrEqual(title.clientHeight);
			await expect(title.getBoundingClientRect().right).toBeLessThanOrEqual(
				actions.getBoundingClientRect().left,
			);
		}
		for (const row of fileRows(canvas)) {
			await expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
			const time = within(row).getByRole("time");
			await expect(time).toBeVisible();
			await expect(time.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
		}
	},
});

const busyFiles = busyProjectFiles({ written: plan, sent: brief });
const CLOCK_TIME = /^\d{1,2}:\d{2}$/;

/** The time `row` shows. */
function timeIn(row: HTMLElement | undefined) {
	if (!row) throw new Error("Missing file row");
	return within(row).getByRole("time");
}

/** Hundreds of files fall under Today, Yesterday and Earlier, where last year's dates carry their year. */
export const HundredsOfFiles = meta.story({
	render: () => (
		<FileListView owner={{ project: revenue }} files={busyFiles} now={busyNow} newFile={newFile} />
	),
	play: async ({ canvas }) => {
		const rowsOn = (day: string) =>
			within(canvas.getByRole("list", { name: day })).getAllByRole("listitem");
		const today = rowsOn("Today");
		const yesterday = rowsOn("Yesterday");
		const earlier = rowsOn("Earlier");
		await expect(today).toHaveLength(BUSY_TODAY_COUNT);
		await expect(yesterday).toHaveLength(BUSY_YESTERDAY_COUNT);
		await expect(earlier).toHaveLength(BUSY_EARLIER_COUNT);
		await expect(timeIn(today[0])).toHaveTextContent(CLOCK_TIME);
		await expect(timeIn(yesterday[0])).toHaveTextContent(CLOCK_TIME);
		const september28 = new Date(2026, 8, 28).toLocaleDateString(undefined, {
			day: "numeric",
			month: "short",
		});
		await expect(timeIn(earlier[0]).textContent).toBe(september28);
		await expect(timeIn(earlier.at(-1))).toHaveTextContent("2025");
	},
});

/** Rename an open document by clicking its name or choosing Rename file in File actions. */
export const ListWithOneOpen = meta.story({
	render: function OpenDocument() {
		const [title, setTitle] = useState(plan.title);
		return (
			<FileStageView
				navigation={<OwnerPageCrumb page="files" owner={{ project: revenue }} />}
				file={atVersion({ ...plan, title }, 3, planContent)}
				versions={versions}
				now={now}
				onVersionChange={fn()}
				onClose={fn()}
				onRename={async (name) => {
					renameFile(name);
					setTitle(name);
				}}
			/>
		);
	},
	play: async ({ canvas, userEvent }) => {
		const actions = canvas.getByRole("button", { name: "File actions" });
		const startFromMenu = async () => {
			await userEvent.click(actions);
			await userEvent.click(await screen.findByRole("menuitem", { name: "Rename file" }));
			await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
			await waitFor(() => expect(canvas.getByRole("textbox", { name: "File name" })).toHaveFocus());
		};
		const titleButton = () => canvas.getByRole("button", { name: `${plan.title}, rename file` });
		const name = within(titleButton()).getByText(plan.title);
		await userEvent.hover(name);
		await waitFor(() => expect(screen.getByText("Rename")).toBeVisible());
		await userEvent.click(name);
		const input = canvas.getByRole("textbox", { name: "File name" });
		await expect(input).toHaveFocus();
		await expect(input).toHaveValue(plan.title);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(titleButton()).toHaveFocus());
		await startFromMenu();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(actions).toHaveFocus());
		await startFromMenu();
		await userEvent.keyboard("{Enter}");
		await expect(renameFile).not.toHaveBeenCalledWith(plan.title);
		await userEvent.click(titleButton());
		await userEvent.keyboard("Outreach brief{Enter}");
		await expect(renameFile).toHaveBeenCalledWith("Outreach brief");
		await expect(await canvas.findByRole("heading", { name: "Outreach brief" })).toBeVisible();
	},
});

/** On a phone, File actions sits opposite Back and keeps Rename file in reach. */
export const ListWithOneOpenOnAPhone = meta.story({
	...ListWithOneOpen.input,
	globals: { viewport: { value: "mobile1" } },
});

/** Before any file is made, the page says how one gets here, and New file starts one. */
export const Empty = meta.story({
	render: () => (
		<FileListView owner={{ project: revenue }} files={[]} now={now} newFile={newFile} />
	),
	play: async ({ canvas, userEvent }) => {
		const heading = canvas.getByRole("heading", { level: 1 });
		await expect(heading).toHaveTextContent(`No files from ${revenue.name} yet`);
		const action = canvas.getByRole("button", { name: "New file" });
		await expect(action.getBoundingClientRect().top).toBeGreaterThan(
			heading.getBoundingClientRect().bottom,
		);
		await userEvent.click(action);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Slide deck" }));
		await expect(createFile).toHaveBeenCalledWith("slides");
	},
});

/**
 * Those who may edit the project's files rename one from its row, in a dialog
 * that starts with its name and saves once the name changes.
 */
export const RenameFromTheList = meta.story({
	args: { onRename: fn() },
	render: ({ onRename }) => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan, brief]}
			now={now}
			newFile={newFile}
			renameFile={onRename}
			deleteFile={fn()}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		const actions = canvas.getByRole("button", { name: `File actions for ${plan.title}` });
		await userEvent.hover(actions);
		await waitFor(() => expect(screen.getByText("File actions")).toBeVisible());
		await expect(actions).toHaveAccessibleName(`File actions for ${plan.title}`);
		await userEvent.click(actions);
		await screen.findByRole("menu", { name: "File actions" });
		await userEvent.click(screen.getByRole("menuitem", { name: "Rename file" }));
		await screen.findByRole("dialog", { name: "Rename file" });
		await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await expect(args.onRename).not.toHaveBeenCalled();

		await userEvent.click(actions);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Rename file" }));
		await screen.findByRole("dialog", { name: "Rename file" });
		const name = screen.getByRole("textbox", { name: "Name" });
		await expect(name).toHaveValue(plan.title);
		const save = screen.getByRole("button", { name: "Save" });
		await expect(save).toBeDisabled();
		await userEvent.clear(name);
		await userEvent.type(name, "Outreach brief");
		await userEvent.click(save);
		await expect(args.onRename).toHaveBeenCalledWith(plan.id, "Outreach brief");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	},
});

/** A rename that fails is said in the dialog, which stays open to try again. */
export const RenameFailed = meta.story({
	args: {
		onRename: fn(() =>
			Promise.reject(
				new NotFound({ message: userText`There's no such file, or you can't see it` }),
			),
		),
	},
	render: ({ onRename }) => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan]}
			now={now}
			newFile={newFile}
			renameFile={onRename}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: `File actions for ${plan.title}` }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Rename file" }));
		await screen.findByRole("dialog", { name: "Rename file" });
		const name = screen.getByRole("textbox", { name: "Name" });
		await userEvent.type(name, " draft");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));
		await expect(args.onRename).toHaveBeenCalledWith(plan.id, `${plan.title} draft`);
		const failure = await screen.findByRole("alert");
		await expect(failure).toHaveTextContent("Couldn't rename the file");
		await expect(failure).toHaveTextContent("There's no such file, or you can't see it");
		await expect(name).toHaveValue(`${plan.title} draft`);
	},
});

/** While a rename saves, the dialog waits for it and can't be closed. */
export const Renaming = meta.story({
	args: { onRename: fn(() => new Promise<never>(() => undefined)) },
	render: ({ onRename }) => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan]}
			now={now}
			newFile={newFile}
			renameFile={onRename}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: `File actions for ${plan.title}` }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Rename file" }));
		const dialog = await screen.findByRole("dialog", { name: "Rename file" });
		await userEvent.type(screen.getByRole("textbox", { name: "Name" }), " draft");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));
		await expect(args.onRename).toHaveBeenCalledWith(plan.id, `${plan.title} draft`);
		await expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
		await expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await userEvent.keyboard("{Escape}");
		await expect(dialog).toBeVisible();
	},
});

/** Deleting a file from its row asks first. */
export const DeleteFromTheList = meta.story({
	args: { onDelete: fn() },
	render: ({ onDelete }) => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan]}
			now={now}
			newFile={newFile}
			deleteFile={onDelete}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: `File actions for ${plan.title}` }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		await screen.findByRole("dialog", { name: `Delete ${plan.title}?` });
		await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
		await userEvent.click(screen.getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalledWith(plan.id);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	},
});

/** A deletion that fails is said in the dialog, which stays open. */
export const DeleteFailed = meta.story({
	args: {
		onDelete: fn(() =>
			Promise.reject(
				new Forbidden({
					message: userText`You aren't allowed to do that here. Someone who manages it can do it, or let you`,
				}),
			),
		),
	},
	render: ({ onDelete }) => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan]}
			now={now}
			newFile={newFile}
			deleteFile={onDelete}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: `File actions for ${plan.title}` }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		await screen.findByRole("dialog", { name: `Delete ${plan.title}?` });
		await userEvent.click(screen.getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalledWith(plan.id);
		await expect(await screen.findByRole("alert")).toHaveTextContent(
			"You aren't allowed to do that here",
		);
	},
});

/** While a file is deleted, the dialog waits for it and can't be closed. */
export const Deleting = meta.story({
	args: { onDelete: fn(() => new Promise<never>(() => undefined)) },
	render: ({ onDelete }) => (
		<FileListView
			owner={{ project: revenue }}
			files={[deck, plan]}
			now={now}
			newFile={newFile}
			deleteFile={onDelete}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: `File actions for ${plan.title}` }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		const dialog = await screen.findByRole("dialog", { name: `Delete ${plan.title}?` });
		// Once it has opened, which it fades in to do.
		await waitFor(() => expect(dialog).toBeVisible());
		await userEvent.click(screen.getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalledWith(plan.id);
		await expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
		await expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await userEvent.keyboard("{Escape}");
		await expect(dialog).toBeVisible();
	},
});

/** Copy link puts the file's full address on the clipboard and closes the menu. */
export const CopyLink = meta.story({
	render: () => (
		<FileListView owner={{ project: revenue }} files={[deck, plan]} now={now} newFile={newFile} />
	),
	play: async ({ canvas, userEvent }) => {
		const copied = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
		try {
			await userEvent.click(canvas.getByRole("button", { name: `File actions for ${plan.title}` }));
			await userEvent.click(await screen.findByRole("menuitem", { name: "Copy link" }));
			await expect(copied).toHaveBeenCalledWith(
				expect.stringMatching(new RegExp(`^https?://[^/]+/.+/files/${plan.id}$`)),
			);
			await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		} finally {
			copied.mockRestore();
		}
	},
});

/** The message the account list was sent with, in the project's chat. */
const briefMessage = storyMessage({
	id: "f5",
	chatId: storyProjectChatFor(revenue).id,
	by: "you",
	text: "Here's the account list for the outreach plan.",
	at: "2026-10-01T07:55:00.000Z",
});

/** An upload can be deleted without a built-in editor. Its chat stays available while it exists. */
export const AttachmentActions = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/projects/:projectId/files`, () =>
				HttpResponse.json([plan, { ...brief, chatId: briefMessage.chatId }]),
			),
			...appHandlers({ projectChatMessages: { [revenue.id]: [briefMessage] } }),
		);
	},
	render: () => (
		<div className="min-w-0 flex-1">
			<StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/files`} />
		</div>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(
			await canvas.findByRole("button", { name: `File actions for ${brief.title}` }),
		);
		await waitFor(() => expect(screen.getByRole("menuitem", { name: "Delete" })).toBeVisible());
		const openChat = screen.getByRole("menuitem", { name: "Open chat" });
		await expect(openChat).toHaveAttribute(
			"href",
			expect.stringContaining(`/${briefMessage.chatId}`),
		);
		await userEvent.click(openChat);
		await canvas.findByRole("log", { name: "Chat messages" });
		await waitFor(() => expect(canvas.getByText(briefMessage.content)).toBeVisible());
	},
});

/** A member without Rename or Delete can still use these menus. */
async function openFileMenu(
	userEvent: Pick<UserEventObject, "click" | "pointer">,
	name: "Export" | "Version history",
	buttonLabel: string = name,
) {
	const desktop = matchesMedia(SIDE_BY_SIDE);
	const trigger = screen.getByRole("button", { name: desktop ? buttonLabel : "File actions" });
	if (desktop) {
		await expect(screen.queryByRole("button", { name: "File actions" })).toBeNull();
		await userEvent.click(trigger);
	} else {
		await expect(screen.queryByRole("button", { name: /^(Export|Version history)/ })).toBeNull();
		await userEvent.click(trigger);
		const item = await screen.findByRole("menuitem", { name });
		await expect(screen.queryByRole("menuitem", { name: /Rename file|Delete/ })).toBeNull();
		await userEvent.pointer({ target: item, keys: "[TouchA]" });
	}
	return trigger;
}

async function closeFileMenu(userEvent: Pick<UserEventObject, "keyboard">) {
	await userEvent.keyboard("{Escape}");
	if (!matchesMedia(SIDE_BY_SIDE)) {
		await waitFor(() => expect(screen.getAllByRole("menu")).toHaveLength(1));
		await userEvent.keyboard("{Escape}");
	}
	// Wait for the focus guards to leave before the story's accessibility check.
	await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

/**
 * A document opened large and read, as one is at an earlier version or where
 * it can't be edited: drawn as markdown, with who wrote it and when. Export
 * opens straight to the formats it can be saved as: here the markdown it is
 * kept as.
 */
export const Document = meta.story({
	render: () => (
		<FileStageView
			file={atVersion(plan, 3, planContent)}
			versions={versions}
			now={now}
			onVersionChange={fn()}
			onClose={fn()}
		/>
	),
	play: async ({ canvas, userEvent }) => {
		await expect(canvas.getByRole("heading", { name: "Risks" })).toBeVisible();
		await expect(
			canvas.getByText(
				(_, element) =>
					/^Growth Desk \S/.test(element?.textContent ?? "") && element?.tagName === "P",
			),
		).toBeVisible();
		await expect(canvas.queryByRole("button", { name: /rename file/i })).toBeNull();
		if (matchesMedia(SIDE_BY_SIDE)) {
			await expect(canvas.getByRole("button", { name: "Version history" })).toBeVisible();
		}
		const trigger = await openFileMenu(userEvent, "Export");
		const markdown = await screen.findByRole("menuitem", { name: /^Markdown/ });
		// Once it has opened, which it fades in to do.
		await waitFor(() => expect(markdown).toBeVisible());
		await expect(markdown).toHaveTextContent("Plain-text .md file");
		// The menu is as wide as its items, not as narrow as Export, so what a format is stays on one line.
		const description = document.createRange();
		description.selectNodeContents(within(markdown).getByText("Plain-text .md file"));
		await expect(description.getClientRects()).toHaveLength(1);
		await closeFileMenu(userEvent);
		await expect(trigger).toHaveFocus();
	},
});

/**
 * A document opened from the list while its content loads: named as the list
 * names it, with placeholders where its controls and content will be.
 */
export const DocumentLoading = meta.story({
	render: () => (
		<FileStageView
			file={undefined}
			summary={plan}
			versions={[]}
			now={now}
			onVersionChange={fn()}
			onClose={fn()}
		/>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("heading", { name: plan.title })).toBeVisible();
		await expect(canvas.getByRole("status")).toHaveTextContent("Loading file");
	},
});

/** Those who manage the project can delete a file from its menu, once they confirm it. */
export const Delete = meta.story({
	args: { onDelete: fn() },
	render: ({ onDelete }) => (
		<FileStageView
			file={atVersion(plan, 3, planContent)}
			versions={versions}
			now={now}
			onVersionChange={fn()}
			onClose={fn()}
			deletion={{ pending: false, onDelete }}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "File actions" }));
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		const dialog = await screen.findByRole("dialog", { name: "Delete Q4 outreach plan?" });
		await userEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalled();
	},
});

const outreachSuggestion = suggestionId("s1", { kind: "bot", ...writer });

/** The plan as its live document holds it, with a suggestion Growth Desk made in answer to an edit request. */
const editedPlan = liveDocumentSchema(MARKDOWN_FILE_KIND).nodeFromJSON({
	type: "doc",
	content: [
		...documentFromMarkdown("# Q4 outreach plan\n\n## Goals").toJSON().content,
		{
			type: "paragraph",
			content: [
				{ type: "text", text: "Book " },
				{
					type: "text",
					text: "40",
					marks: [{ type: "deletion", attrs: { id: outreachSuggestion } }],
				},
				{
					type: "text",
					text: "60",
					marks: [{ type: "insertion", attrs: { id: outreachSuggestion } }],
				},
				{ type: "text", text: " discovery calls with mid-market accounts." },
			],
		},
		...documentFromMarkdown(planContent.slice(planContent.indexOf("## Risks"))).toJSON().content,
	],
});

/** The plan at its current version, made in the project's chat, where an edit request goes. */
const livePlan: WrittenFile & { kind: typeof MARKDOWN_FILE_KIND } = {
	...atVersion(plan, 3, planContent),
	kind: MARKDOWN_FILE_KIND,
	chatId: storyProjectChatFor(revenue).id,
};

function EditedLive({
	readOnly = false,
	file = livePlan,
}: {
	readOnly?: boolean;
	file?: typeof livePlan;
}) {
	const joined = useHeldLiveDocument(file.id, editedPlan, file.kind, readOnly);
	const chat = useFileChat({ file, owner: { project: revenue }, memberId: storyMember.id });
	return (
		<FileEditorStageView
			chat={chat}
			summary={undefined}
			file={file}
			as={storyMember}
			versions={versions}
			now={now}
			onVersionChange={fn()}
			onClose={fn()}
			deletion={readOnly ? undefined : { pending: false, onDelete: fn() }}
			joined={joined && { document: joined, Editor: LiveFileEditor }}
		/>
	);
}

const SUGGESTIONS_IN_CHAT = { name: "Suggested changes to this file" };
const GROWTH_DESKS = { name: "Suggestion from Growth Desk" };

/**
 * A document's current version, edited live where it is read: the editor in
 * place of its content, how the member's changes land beside Export, whether
 * what is typed is saved after its title (here never, as the story's copy is
 * sent nowhere), and a bot's suggestion to accept or undo in the editor or chat.
 * Export offers Word, PDF and Markdown.
 */
export const DocumentEditedLive = meta.story({
	render: () => <EditedLive />,
	play: async ({ canvas, userEvent }) => {
		const text = await canvas.findByRole("textbox", { name: plan.title });
		await expect(text).toHaveAttribute("contenteditable", "true");
		await expect(await canvas.findByText("Saving")).toBeVisible();
		const chat = await canvas.findByRole("complementary", { name: "File chat" });
		const listed = await within(chat).findByRole("region", SUGGESTIONS_IN_CHAT);
		await expect(within(listed).getByRole("group", GROWTH_DESKS)).toBeVisible();
		for (const card of canvas.getAllByRole("group", GROWTH_DESKS)) await expect(card).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "File actions" }));
		const actions = await screen.findByRole("menu", { name: "File actions" });
		await expect(within(actions).queryByRole("menuitem", { name: /^Import/ })).toBeNull();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		canvas.getByRole("button", { name: "Export" }).focus();
		await userEvent.keyboard("{Enter}");
		const word = await screen.findByRole("menuitem", { name: /^Word/ });
		await waitFor(() => expect(word).toHaveFocus());
		await waitFor(() => expect(word).toBeVisible());
		await expect(screen.getByRole("menuitem", { name: /^PDF/ })).toBeVisible();
		await expect(screen.getByRole("menuitem", { name: /^Markdown/ })).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	},
});

/** The full-screen toggle leaves full screen as it entered it, bringing back the file chat if it was open. */
export const ExitFullScreen = meta.story({
	globals: { viewport: { value: "ipad11p" } },
	render: () => <EditedLive />,
	play: async ({ canvas, userEvent }) => {
		const chatButton = await canvas.findByRole("button", { name: "Chat" });
		const fullScreen = canvas.getByRole("button", { name: "Full screen" });
		const fileChat = { name: "File chat" };

		await userEvent.click(fullScreen);
		await expect(fullScreen).toHaveAccessibleName("Exit full screen");
		await userEvent.click(fullScreen);
		await expect(fullScreen).toHaveAccessibleName("Full screen");
		await expect(chatButton).toBeVisible();
		await expect(canvas.queryByRole("complementary", fileChat)).toBeNull();

		await userEvent.click(chatButton);
		await expect(canvas.getByRole("complementary", fileChat)).toBeVisible();
		await userEvent.click(fullScreen);
		await expect(canvas.queryByRole("complementary", fileChat)).toBeNull();
		await expect(fullScreen).toHaveAccessibleName("Exit full screen");
		await userEvent.click(fullScreen);
		await expect(canvas.getByRole("complementary", fileChat)).toBeVisible();
	},
});

/** A member picks a brief for a new file chat and writes the instruction that will start the chat. */
export const FirstEditWithAnAttachment = meta.story({
	beforeEach({ msw }) {
		msw.use(...uploadHandlers());
	},
	render: () => (
		<EditedLive file={{ ...livePlan, id: "0199a3a0-0000-7000-8000-0000000000f5", chatId: null }} />
	),
	play: async ({ canvas, userEvent }) => {
		const panel = await canvas.findByRole("complementary", { name: "File chat" });
		const chat = within(panel);
		const message = chat.getByRole("textbox");
		// A previous run can leave its unsent message in the file's saved draft.
		await userEvent.clear(message);
		const picker = panel.querySelector<HTMLInputElement>('input[type="file"]');
		if (!picker) throw new Error("Missing file chat picker");
		const launchBrief = new File(["Launch on Tuesday"], "launch-brief.txt", { type: "text/plain" });
		await userEvent.upload(picker, launchBrief);
		await expect(await chat.findByText(`${launchBrief.size} B`)).toBeVisible();
		await expect(chat.getByRole("button", { name: "Send message" })).toBeDisabled();
		await userEvent.type(message, "Update the goals using this brief.");
		await waitFor(() => expect(chat.getByRole("button", { name: "Send message" })).toBeEnabled());
		await expect(chat.getByRole("heading", { name: /New chat/ })).toBeVisible();
	},
});

/** A viewer follows the live document and can read the chat where it was created. */
export const DocumentViewedLive = meta.story({
	render: () => <EditedLive readOnly />,
	play: async ({ canvas, userEvent }) => {
		await expect(await canvas.findByText("View only")).toBeVisible();
		await expect(
			canvas.getByLabelText(plan.title, { selector: "[contenteditable]" }),
		).toHaveAttribute("contenteditable", "false");
		await expect(canvas.queryByRole("button", { name: "Send message" })).toBeNull();
		await openFileMenu(userEvent, "Version history");
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: /^Version 3/ })).toHaveAttribute(
				"aria-current",
				"true",
			),
		);
		await closeFileMenu(userEvent);
	},
});

/**
 * The bot at work on a request in the file's chat: said under the chat's
 * composer, as in any chat, and nowhere else.
 */
export const FileChatWhileTheBotWorks = meta.story({
	beforeEach({ msw }) {
		const chatId = storyProjectChatFor(revenue).id;
		const chatUrl = `${import.meta.env.VITE_API_URL}/chats/${chatId}`;
		const turnId = "0199a3a0-0000-7000-8000-0000000006f2";
		const request = storyMessage({
			id: "f1",
			chatId,
			by: "you",
			text: "Tighten the goals.",
			at: new Date(Date.now() - 15_000).toISOString(),
		});
		const reply = storyMessage({
			id: "f2",
			chatId,
			by: growthDesk,
			text: "I’m reviewing the goals.",
			at: new Date(Date.now() - 12_000).toISOString(),
		});
		const details = storyProjectChatDetails(revenue, storyBots, [
			request,
			{ ...reply, status: "writing" },
		]);
		msw.use(
			http.get(chatUrl, () =>
				HttpResponse.json({
					...details,
					chat: { ...details.chat, working: true },
					permissions: {
						...details.permissions,
						interruptTurns: [{ replyId: reply.id, turnId }],
					},
				}),
			),
			http.post(
				`${chatUrl}/turns/${turnId}/interrupt`,
				() => new HttpResponse(null, { status: 202 }),
			),
		);
	},
	render: () => <EditedLive />,
	play: async ({ canvas }) => {
		const chat = within(await canvas.findByRole("complementary", { name: "File chat" }));
		const atWork = await chat.findByRole("status", { name: "Growth Desk is typing" });
		await expect(atWork).toBeVisible();
		await expect(chat.getByRole("button", { name: "Interrupt reply" })).toBeEnabled();
		await expect(canvas.getAllByRole("status", { name: /typing/ })).toEqual([atWork]);
	},
});

/**
 * On a phone, with the file's chat closed, the foot of the page says the bot
 * is at work; opened, the chat says it under its composer instead.
 */
export const FileChatWhileTheBotWorksOnAPhone = meta.story({
	beforeEach: FileChatWhileTheBotWorks.input.beforeEach,
	render: () => <EditedLive />,
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas, userEvent }) => {
		const onPage = await canvas.findByRole("status", { name: "Growth Desk is typing" });
		await expect(onPage).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Chat" }));
		const chat = within(await canvas.findByRole("complementary", { name: "File chat" }));
		const atWork = await chat.findByRole("status", { name: "Growth Desk is typing" });
		await expect(atWork).toBeVisible();
		await expect(chat.getByRole("button", { name: "Interrupt reply" })).toBeEnabled();
		await expect(canvas.getAllByRole("status", { name: /typing/ })).toEqual([atWork]);
	},
});

/** On a phone the document edited live takes the whole screen, its suggestion as wide as the text. */
export const DocumentEditedLiveOnAPhone = meta.story({
	render: () => <EditedLive />,
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("textbox", { name: plan.title })).toBeVisible();
		await expect(await canvas.findByRole("group", GROWTH_DESKS)).toBeVisible();
	},
});

/** The creator left the project. Even on a phone the default bot's name and Send stay in reach. */
export const EditRequestOnAPhone = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: storyBots.filter((bot) => bot.id !== accountManager.id) }));
	},
	render: () => (
		<EditedLive
			file={{ ...livePlan, createdBy: { botId: accountManager.id, name: accountManager.name } }}
		/>
	),
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas, userEvent }) => {
		const editor = await canvas.findByRole("textbox", { name: plan.title });
		const risk = within(editor).getByText("Holiday slowdown in December");
		editor.focus();
		document.getSelection()?.selectAllChildren(risk);
		const tools = await screen.findByRole("toolbar", { name: "Selected text" });
		await userEvent.click(await within(tools).findByRole("button", { name: "Edit with bot" }));

		const instruction = await canvas.findByRole("textbox", {
			name: "What Growth Desk should change",
		});
		await expect(instruction).toHaveFocus();
		const send = canvas.getByRole("button", { name: "Send" });
		await expect(send).toBeDisabled();
		await userEvent.type(instruction, "Suggest a way to reduce this risk.");
		await expect(send.getBoundingClientRect().right).toBeLessThanOrEqual(
			editor.getBoundingClientRect().right,
		);
		await userEvent.tab();
		await expect(send).toHaveFocus();
	},
});

/**
 * On a phone, with the chat over the document, the bot's suggestion is
 * listed above the composer, so a member accepts it without leaving the chat
 * and finds the document changed once they hide it.
 */
export const SuggestionAcceptedInTheChatOnAPhone = meta.story({
	render: () => <EditedLive />,
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Chat" }));
		const chat = await canvas.findByRole("complementary", { name: "File chat" });
		const listed = await within(chat).findByRole("region", SUGGESTIONS_IN_CHAT);
		const suggestion = within(listed).getByRole("group", GROWTH_DESKS);
		await expect(suggestion).toHaveTextContent("Growth Desk changed “40” to “60”.");
		await userEvent.click(within(suggestion).getByRole("button", { name: "Accept" }));
		await waitFor(() => expect(within(chat).queryByRole("region", SUGGESTIONS_IN_CHAT)).toBeNull());
		await userEvent.click(canvas.getByRole("button", { name: "Hide chat" }));
		await expect(await canvas.findByText(/Book 60 discovery calls/)).toBeVisible();
		await expect(canvas.queryByRole("group", GROWTH_DESKS)).toBeNull();
	},
});

/** The review at its current version, made in the project's chat, where an edit request goes. */
const liveReview: WrittenFile & { kind: "slides" } = {
	...atVersion(deck, 2, deckContent),
	kind: "slides",
	chatId: storyProjectChatFor(revenue).id,
};

const reviewDeck = deckOf(deckContent);

/** The review with Growth Desk's suggestions on its second, third and fifth slides, in answer to edit requests. */
const suggestedReview = (
	[
		["40", "60"],
		["December", "November"],
		["doubled", "tripled"],
		["listen", "measure"],
	] as const
).reduce(
	(deck: Node, [before, after], index) => withBotSuggestion(deck, before, after, `s${index + 1}`),
	reviewDeck,
);

function DeckEditedLiveStage({
	content = reviewDeck,
	navigation,
}: {
	content?: Node;
	navigation?: ReactNode;
}) {
	const joined = useHeldLiveDocument(liveReview.id, content, "slides");
	const chat = useFileChat({
		file: liveReview,
		owner: { project: revenue },
		memberId: storyMember.id,
	});
	return (
		<FileEditorStageView
			navigation={navigation}
			chat={chat}
			summary={undefined}
			file={liveReview}
			as={storyMember}
			versions={versions}
			now={now}
			onVersionChange={fn()}
			onClose={fn()}
			deletion={undefined}
			joined={joined && { document: joined, Editor: LiveFileEditor }}
		/>
	);
}

/**
 * Export offers PowerPoint,
 * PDF and HTML, and Present opens the deck at the selected slide.
 */
export const DeckEditedLive = meta.story({
	beforeEach({ msw }) {
		msw.use(chartImageHandler);
	},
	render: () => <DeckEditedLiveStage />,
	play: async ({ canvas, userEvent }) => {
		const slides = await canvas.findByRole("navigation", { name: "Slides" });
		await expect(within(slides).getByRole("button", { name: /^Slide 1:/ })).toBeVisible();
		await openFileMenu(userEvent, "Export");
		await waitFor(() =>
			expect(screen.getByRole("menuitem", { name: /^PowerPoint/ })).toBeVisible(),
		);
		await expect(screen.getByRole("menuitem", { name: /^PDF/ })).toBeVisible();
		await expect(screen.getByRole("menuitem", { name: /^HTML/ })).toBeVisible();
		await closeFileMenu(userEvent);
		await userEvent.click(canvas.getByRole("button", { name: "Present" }));
		const presenting = await screen.findByRole("dialog", { name: `Presenting ${deck.title}` });
		await expect(within(presenting).getByText("1 / 5")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	},
});

/**
 * A deck with Growth Desk's suggestions on several slides, each listed in the
 * chat with its slide, the list scrolling rather than crowding out the chat.
 * A slide's button puts it on the stage, and a suggestion on a slide off the
 * stage is accepted from the chat.
 */
export const DeckSuggestionsInTheChat = meta.story({
	beforeEach: DeckEditedLive.input.beforeEach,
	render: () => <DeckEditedLiveStage content={suggestedReview} />,
	play: async ({ canvas, userEvent }) => {
		const chat = await canvas.findByRole("complementary", { name: "File chat" });
		const listed = within(await within(chat).findByRole("region", SUGGESTIONS_IN_CHAT));
		await expect(listed.getAllByRole("group", GROWTH_DESKS)).toHaveLength(4);
		await userEvent.click(listed.getByRole("button", { name: "Slide 3" }));
		const current = canvas.getByRole("region", { name: "Current slide" });
		await expect(
			await within(current).findByRole("heading", { name: "Pipeline by stage" }),
		).toBeVisible();
		const onQuote = listed.getAllByRole("group", GROWTH_DESKS).at(-1);
		if (!onQuote) throw new Error("The chat lists no suggestions");
		await expect(onQuote).toHaveTextContent("Growth Desk changed “listen” to “measure”.");
		await expect(within(onQuote).getByRole("button", { name: "Slide 5" })).toBeVisible();
		await userEvent.click(within(onQuote).getByRole("button", { name: "Accept" }));
		await waitFor(() => expect(listed.getAllByRole("group", GROWTH_DESKS)).toHaveLength(3));
	},
});

/** The Files breadcrumb takes a member back to the project from an open deck. */
export const ListWithADeckOpen = meta.story({
	beforeEach: DeckEditedLive.input.beforeEach,
	render: () => (
		<DeckEditedLiveStage
			navigation={<OwnerPageCrumb page="files" owner={{ project: revenue }} />}
		/>
	),
	play: async ({ canvas }) => {
		const breadcrumb = within(canvas.getByRole("navigation", { name: "Breadcrumb" }));
		await expect(breadcrumb.getByRole("link", { name: "Files" })).toHaveAttribute(
			"href",
			expect.stringMatching(/\/files$/),
		);
		await expect(await canvas.findByRole("navigation", { name: "Slides" })).toBeVisible();
	},
});

/** An earlier version says which of how many it is, and choosing the newest goes back to the current one. */
export const EarlierVersion = meta.story({
	args: { onVersionChange: fn() },
	render: ({ onVersionChange }) => (
		<FileStageView
			file={atVersion(plan, 1, "# Q4 outreach plan\n\n## Goals\n\nTo be decided.\n")}
			versions={versions}
			now={now}
			onVersionChange={onVersionChange}
			onClose={fn()}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByText("v1 of 3")).toBeVisible();
		await openFileMenu(userEvent, "Version history", "Version history, version 1 of 3");
		await userEvent.click(await screen.findByRole("menuitem", { name: /Version 3/ }));
		await expect(args.onVersionChange).toHaveBeenCalledWith(undefined);
		// The accessibility check after the story would otherwise catch the
		// menu's focus guards while it is still closing.
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	},
});

/** A numbered link keeps the upload read-only, even before anyone edits it. */
export const OriginalUpload = meta.story({
	beforeEach({ msw }) {
		const original = {
			name: "Q4 outreach plan.docx",
			contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
			size: 48_200,
		};
		const shownVersion = {
			number: 1,
			author: brief.createdBy,
			createdAt: brief.createdAt,
			original,
		};
		const upload = {
			...brief,
			title: original.name,
			chatId: briefMessage.chatId,
			original,
			shownVersion,
		};
		const api = import.meta.env.VITE_API_URL;
		const file = `${api}/files/${upload.id}`;
		msw.use(
			http.get(`${api}/projects/${revenue.id}/files`, () => HttpResponse.json([upload])),
			http.get(file, () => HttpResponse.json(upload)),
			http.get(`${file}/versions/1`, () => HttpResponse.json(upload)),
			http.get(`${file}/versions`, () => HttpResponse.json([shownVersion])),
			...appHandlers({
				projectChatMessages: {
					[revenue.id]: [
						{
							...briefMessage,
							parts: [...briefMessage.parts, { type: "file", id: upload.id, ...original }],
						},
					],
				},
			}),
		);
	},
	render: () => (
		<div className="min-w-0 flex-1">
			<StoryApp
				path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${briefMessage.chatId}?file=${brief.id}&version=1`}
			/>
		</div>
	),
	play: async ({ canvas, userEvent }) => {
		await expect(await canvas.findByRole("link", { name: "Download original" })).toHaveAttribute(
			"href",
			expect.stringContaining(`/files/${brief.id}/original`),
		);
		if (matchesMedia(SIDE_BY_SIDE)) {
			await expect(canvas.queryByRole("button", { name: "File actions" })).toBeNull();
		} else {
			await userEvent.click(canvas.getByRole("button", { name: "File actions" }));
			await screen.findByRole("menuitem", { name: "Version history" });
			await expect(screen.getAllByRole("menuitem")).toHaveLength(1);
			await userEvent.keyboard("{Escape}");
			await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		}
		await expect(canvas.queryByRole("button", { name: "Edit" })).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Open latest version" }));
		await expect(await canvas.findByRole("button", { name: "Edit" })).toBeEnabled();
	},
});

/** An older version stays visible beside Open latest version with File actions closed. */
export const EarlierVersionOnAPhone = meta.story({
	...EarlierVersion.input,
	globals: { viewport: { value: "mobile1" } },
});

/**
 * An HTML page runs in a sandboxed frame with an opaque origin and no network,
 * so its scripts work but cannot act as the viewer.
 */
export const HtmlPage = meta.story({
	args: { onClose: fn() },
	render: function OpenPage({ onClose }) {
		const [title, setTitle] = useState(dashboard.title);
		const file = atVersion({ ...dashboard, title }, 1, pageContent);
		return (
			<FileStageView
				navigation={<OwnerPageCrumb page="files" owner={{ project: revenue }} />}
				file={file}
				versions={[file.shownVersion]}
				now={now}
				onVersionChange={fn()}
				onRename={async (title) => setTitle(title)}
				onClose={onClose}
			/>
		);
	},
	play: async ({ args, canvas, userEvent }) => {
		const back = canvas.queryByRole("button", { name: "Back" });
		const parent = (back ?? canvas.getByRole("link", { name: "Files" })).getBoundingClientRect();
		const title = canvas.getByRole("heading", { name: dashboard.title }).getBoundingClientRect();
		await expect(title.y + title.height / 2).toBeCloseTo(parent.y + parent.height / 2, 0);
		const frame = canvas.getByTitle("Pipeline by stage");
		await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
		await expect(frame.getAttribute("srcdoc")).toContain(PAGE_CONTENT_POLICY);
		// An opaque origin: the app cannot reach into the frame, nor the frame out to the app.
		await expect((frame as HTMLIFrameElement).contentDocument).toBeNull();
		await userEvent.click(back ?? canvas.getByRole("button", { name: "Close" }));
		await expect(args.onClose).toHaveBeenCalled();
	},
});

/** On a phone, even readers can export and see version history from File actions. */
export const DocumentOnAPhone = meta.story({
	...Document.input,
	globals: { viewport: { value: "mobile1" } },
});

const written = (tool: string, file: ListedWrittenFile): ToolCallPart => ({
	type: "tool_call",
	id: `0199a3a0-0000-7000-8000-0000000003${file.id.slice(-2)}`,
	tool,
	input: {},
	output: {
		status: "written",
		fileId: file.id,
		kind: file.kind,
		title: file.title,
		version: file.version,
	},
	status: "completed",
	error: null,
	approval: null,
	atOffset: 0,
	startedAt: "2026-10-01T08:10:00.000Z",
	finishedAt: "2026-10-01T08:10:01.000Z",
});

/**
 * Under a bot's tool line, a file its reply wrote, read from the call's
 * result and fetched at that version: its start over the line naming it.
 */
export const InAChat = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/files/:fileId/versions/3`, () =>
				HttpResponse.json(atVersion(plan, 3, planContent)),
			),
		);
	},
	render: () => (
		<QueryPreview>
			<div className="p-6 pl-12">
				<FileCards parts={[written("file_edit", plan)]} botName={writer.name} onOpen={fn()} />
			</div>
		</QueryPreview>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByText("Document by Growth Desk")).toBeVisible();
		await expect(await canvas.findByRole("heading", { name: "Goals" })).toBeVisible();
	},
});

/**
 * Under a bot's tool line, a deck its reply wrote: its first slide, cut off
 * at the preview's height, over the line naming it and how many slides it has.
 */
export const DeckInAChat = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/files/:fileId/versions/2`, () =>
				HttpResponse.json(atVersion(deck, 2, deckContent)),
			),
		);
	},
	render: () => (
		<QueryPreview>
			<div className="w-full p-6 pl-12">
				<FileCards parts={[written("file_write", deck)]} botName={writer.name} onOpen={fn()} />
			</div>
		</QueryPreview>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByText("Slides by Growth Desk")).toBeVisible();
		await expect(await canvas.findByText("5 slides")).toBeVisible();
		await expect(await canvas.findByText("Q4 outreach plan")).toBeVisible();
	},
});

/** At a phone's width the slide shrinks with the card, as one piece. */
export const DeckInAChatOnAPhone = meta.story({
	beforeEach: DeckInAChat.input.beforeEach,
	render: DeckInAChat.input.render,
	globals: { viewport: { value: "mobile1" } },
});

/** On a phone, the card fits the screen, with who made it whole on its line. */
export const InAChatOnAPhone = meta.story({
	beforeEach: InAChat.input.beforeEach,
	render: InAChat.input.render,
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas }) => {
		const facts = canvas.getByText("Document by Growth Desk");
		const card = canvas.getByRole("article", { name: "Q4 outreach plan" });
		await expect(facts.scrollWidth).toBeLessThanOrEqual(facts.clientWidth);
		await expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
	},
});

function QueryPreview({ children }: { children: ReactNode }) {
	const [queryClient] = useState(
		() => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
	);
	useEffect(() => () => queryClient.clear(), [queryClient]);
	return (
		<QueryClientProvider client={queryClient}>
			<SessionContext value={{ user: storyMember, error: undefined, refresh: async () => {} }}>
				<SuggestionAuthors>{children}</SuggestionAuthors>
			</SessionContext>
		</QueryClientProvider>
	);
}

function SuggestionAuthors({ children }: { children: ReactNode }) {
	const authorOf = useWorkspaceSuggestionAuthors();
	return <SuggestionAuthor value={authorOf}>{children}</SuggestionAuthor>;
}

const asWritten = (summary: ListedWrittenFile, title = summary.title): FileAsWritten => ({
	fileId: summary.id,
	kind: summary.kind,
	title,
	version: summary.version,
});

/** The full title, bot name and deleted status stay readable in a narrow chat. */
export const FileCardsOnAPhone = meta.story({
	globals: { viewport: { value: "mobile1" } },
	args: { onOpen: fn() },
	render: ({ onOpen }) => (
		<div className="w-full p-6 pl-12">
			<Stack gap={2}>
				<FileCardView
					file={asWritten(plan, longTitle)}
					botName="Customer Success Operations"
					content={planContent}
					preview={false}
					onOpen={onOpen}
				/>
				<FileCardView
					file={asWritten(dashboard)}
					botName="Customer Success Operations"
					content="deleted"
					onOpen={onOpen}
				/>
			</Stack>
		</div>
	),
	play: async ({ args, canvas, userEvent }) => {
		const author = "Document by Customer Success Operations";
		const deleted = "Page by Customer Success Operations, deleted";
		for (const text of [longTitle, author, deleted]) {
			const label = canvas.getByText(text);
			await expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
			await expect(label.scrollHeight).toBeLessThanOrEqual(label.clientHeight);
		}
		await expect(canvas.getByRole("article", { name: longTitle })).toHaveAccessibleDescription(
			author,
		);
		const open = canvas.getByRole("button", { name: `Open ${longTitle}` });
		await userEvent.tab();
		await expect(open).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(args.onOpen).toHaveBeenCalledOnce();
	},
});

/**
 * A document's card shows its start, and opens it large from its line, or
 * from anywhere on what it shows.
 */
export const InlineDocument = meta.story({
	args: { onOpen: fn() },
	render: ({ onOpen }) => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView
				file={asWritten(plan)}
				botName={writer.name}
				content={planContent}
				onOpen={onOpen}
			/>
		</div>
	),
	play: async ({ args, canvas, userEvent }) => {
		const goals = canvas.getByRole("heading", { name: "Goals" });
		await expect(goals).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Open Q4 outreach plan" }));
		await expect(args.onOpen).toHaveBeenCalledTimes(1);
		await userEvent.click(goals);
		await expect(args.onOpen).toHaveBeenCalledTimes(2);
	},
});

/** A card whose file has been deleted keeps only its name, marked deleted, with nothing to open. */
export const InlineDeleted = meta.story({
	render: () => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView
				file={asWritten(dashboard)}
				botName={writer.name}
				content="deleted"
				onOpen={fn()}
			/>
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByText("Page by Growth Desk, deleted")).toBeVisible();
		await expect(canvas.queryByRole("button")).toBeNull();
	},
});

/** A card whose file could not be loaded still says what it is and opens it, with nothing to preview. */
export const InlineFailed = meta.story({
	render: () => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView file={asWritten(plan)} botName={writer.name} content="failed" onOpen={fn()} />
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("button", { name: "Open Q4 outreach plan" })).toBeVisible();
		await expect(canvas.queryByRole("heading", { name: "Goals" })).toBeNull();
	},
});

/** While a file is open large beside the chat, its card is only its line, which still opens it. */
export const LineOnly = meta.story({
	args: { onOpen: fn() },
	render: ({ onOpen }) => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView
				file={asWritten(plan)}
				botName={writer.name}
				content={planContent}
				preview={false}
				onOpen={onOpen}
			/>
		</div>
	),
	play: async ({ args, canvas, userEvent }) => {
		await expect(canvas.getByText("Document by Growth Desk")).toBeVisible();
		await expect(canvas.queryByRole("heading", { name: "Goals" })).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Open Q4 outreach plan" }));
		await expect(args.onOpen).toHaveBeenCalled();
	},
});

/** An interactive chart drawn by the page itself in the app's tokens: bars that show their value under the pointer. */
const chartPage = `<!doctype html>
<html><head><style>
body { padding: 16px; font-size: 13px; }
h1 { font-size: 15px; margin: 0 0 12px; color: var(--foreground); }
.bar { fill: var(--primary); } .bar:hover { fill: var(--link); } text { fill: var(--muted-foreground); }
#value { height: 18px; color: var(--muted-foreground); }
</style></head><body>
<h1>Pipeline by stage</h1>
<svg id="chart" width="100%" viewBox="0 0 400 180" role="img" aria-label="Pipeline by stage"></svg>
<p id="value">Point at a bar</p>
<script>
const stages = [["Lead", 120], ["Qualified", 84], ["Proposal", 41], ["Won", 18]];
const chart = document.getElementById("chart");
stages.forEach(([name, deals], index) => {
	const height = deals * 1.2;
	const bar = document.createElementNS("http://www.w3.org/2000/svg", "rect");
	Object.entries({ class: "bar", x: 20 + index * 95, y: 160 - height, width: 70, height }).forEach(([key, value]) => bar.setAttribute(key, value));
	bar.addEventListener("mouseenter", () => { document.getElementById("value").textContent = name + ": " + deals + " deals"; });
	chart.append(bar);
	const label = document.createElementNS("http://www.w3.org/2000/svg", "text");
	Object.entries({ x: 55 + index * 95, y: 176, "text-anchor": "middle", "font-size": 12 }).forEach(([key, value]) => label.setAttribute(key, value));
	label.textContent = name;
	chart.append(label);
});
</script>
</body></html>`;

/** A page a reply wrote, running in place over the line that says which bot made it. */
export const InlinePage = meta.story({
	render: () => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView
				file={asWritten(dashboard)}
				botName={writer.name}
				content={chartPage}
				onOpen={fn()}
			/>
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByText("Page by Growth Desk")).toBeVisible();
		await expect(canvas.getByTitle("Pipeline by stage").getAttribute("srcdoc")).toContain(
			"--primary:",
		);
		await expect(canvas.getByRole("button", { name: "Open Pipeline by stage" })).toBeVisible();
		await expect(canvas.getByTitle("Pipeline by stage")).toBeVisible();
	},
});

/** A page from a GitHub run stays off until the member loads it. */
export const PageFromGitHubRun = meta.story({
	render: () => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView
				file={asWritten(dashboard)}
				botName={writer.name}
				content={chartPage}
				outsideRun="github"
				onOpen={fn()}
			/>
		</div>
	),
	play: async ({ canvas, userEvent }) => {
		await expect(canvas.getByText("Written by a run started by a GitHub event.")).toBeVisible();
		await expect(canvas.queryByTitle(dashboard.title)).not.toBeInTheDocument();
		await userEvent.click(canvas.getByRole("button", { name: `Load page ${dashboard.title}` }));
		await expect(canvas.getByTitle(dashboard.title)).toBeVisible();
	},
});

/** Loading the page a reply wrote. */
export const InlinePageLoading = meta.story({
	render: () => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView
				file={asWritten(dashboard)}
				botName={writer.name}
				content={undefined}
				onOpen={fn()}
			/>
		</div>
	),
	play: async ({ canvas }) => {
		await expect(canvas.getByText("Loading…")).toBeVisible();
	},
});

const tallPage = `<!doctype html><html><body style="padding: 16px">${Array.from(
	{ length: 60 },
	(_, row) => `<p style="margin: 0 0 12px">Row ${row + 1}</p>`,
).join("")}</body></html>`;

/** A page taller than its preview: cut off and faded, and opened large to be seen whole. */
export const InlinePageTall = meta.story({
	args: { onOpen: fn() },
	render: ({ onOpen }) => (
		<div className="w-full max-w-xl p-6 pl-12">
			<FileCardView
				file={asWritten(dashboard, "Every deal")}
				botName={writer.name}
				content={tallPage}
				onOpen={onOpen}
			/>
		</div>
	),
	play: async ({ args, canvas, userEvent }) => {
		const frame = await canvas.findByTitle("Every deal");
		await waitFor(() => expect(frame.getBoundingClientRect().height).toBeGreaterThan(400));
		await expect(
			canvas.getByRole("article", { name: "Every deal" }).getBoundingClientRect().height,
		).toBeLessThan(300);
		await userEvent.click(canvas.getByRole("button", { name: "Open Every deal" }));
		await expect(args.onOpen).toHaveBeenCalled();
	},
});

const previewToken = "v1.abc.def.ghi";
const previewUrl = `https://pages.example-content.test/pages/${previewToken}`;
const pageAddress = (url: string | null) =>
	http.get(`${import.meta.env.VITE_API_URL}/files/:fileId/versions/:version/page`, () =>
		HttpResponse.json({ url }),
	);

/** In the app, with pages on the content origin. */
function ContentOriginPreview({ children }: { children: ReactNode }) {
	return (
		<QueryPreview>
			<PagesFromContentOrigin value={true}>{children}</PagesFromContentOrigin>
		</QueryPreview>
	);
}

/**
 * With a content origin set, the page loads from the address the API gives
 * out, the app's theme in its fragment, with the frame asking for the page's
 * policy so Chromium refuses any other site in it.
 */
export const PageFromContentOrigin = meta.story({
	beforeEach({ msw }) {
		msw.use(pageAddress(previewUrl));
	},
	render: () => (
		<ContentOriginPreview>
			<div className="w-full max-w-xl p-6 pl-12">
				<FileCardView
					file={asWritten(dashboard)}
					botName={writer.name}
					content={chartPage}
					onOpen={fn()}
				/>
			</div>
		</ContentOriginPreview>
	),
	play: async ({ canvas }) => {
		const frame = await canvas.findByTitle("Pipeline by stage");
		await waitFor(() =>
			expect(frame.getAttribute("src")).toContain(`${previewUrl}#%7B%22colorScheme%22`),
		);
		await expect(frame).toHaveAttribute("csp", PAGE_CONTENT_POLICY);
		await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
		await expect(frame).not.toHaveAttribute("srcdoc");
	},
});

/** Without a content origin, the page is written into its frame as before. */
export const PageWithoutContentOrigin = meta.story({
	beforeEach({ msw }) {
		msw.use(pageAddress(null));
	},
	render: PageFromContentOrigin.input.render,
	play: async ({ canvas }) => {
		const frame = await canvas.findByTitle("Pipeline by stage");
		await waitFor(() => expect(frame.getAttribute("srcdoc")).toContain(PAGE_CONTENT_POLICY));
		await expect(frame).not.toHaveAttribute("src");
	},
});

/**
 * When the address can't be had, the card says so and offers to ask again,
 * rather than leaving a blank space or writing the page into its frame.
 */
export const PageAddressFailed = meta.story({
	beforeEach({ msw }) {
		let asked = 0;
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/files/:fileId/versions/:version/page`, () => {
				asked += 1;
				return asked === 1
					? HttpResponse.json({ message: "unavailable" }, { status: 503 })
					: HttpResponse.json({ url: previewUrl });
			}),
		);
	},
	render: PageFromContentOrigin.input.render,
	play: async ({ canvas, userEvent }) => {
		await expect(await canvas.findByRole("alert")).toHaveTextContent(
			"This page couldn't be loaded.",
		);
		await expect(canvas.queryByTitle("Pipeline by stage")).toBeNull();

		await userEvent.click(canvas.getByRole("button", { name: "Try again" }));

		const frame = await canvas.findByTitle("Pipeline by stage");
		await expect(frame.getAttribute("src")).toContain(previewUrl);
	},
});

/** A forwarded page from an outside run keeps the same confirmation as the file. */
export const ForwardedOutsideRunPage = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(`${import.meta.env.VITE_API_URL}/pages/open`, () =>
				HttpResponse.json({
					url: previewUrl,
					title: "Pipeline by stage",
					html: chartPage,
					outsideRun: "webhook",
				}),
			),
		);
	},
	render: () => (
		<div className="min-w-0 flex-1">
			<StoryApp path={`/files/preview?token=${previewToken}`} />
		</div>
	),
	play: async ({ canvas, userEvent }) => {
		await expect(await canvas.findByText("HTML preview")).toBeVisible();
		await expect(canvas.getByText(/started by a webhook/)).toBeVisible();
		await expect(canvas.queryByTitle("Pipeline by stage")).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Load page" }));
		const frame = await canvas.findByTitle("Pipeline by stage");
		await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
		await expect(canvas.getByText("HTML preview")).toBeVisible();
	},
});

/** A hidden file and an expired address reveal the same thing. */
export const ForwardedPageUnavailable = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(`${import.meta.env.VITE_API_URL}/pages/open`, () =>
				HttpResponse.json(
					new NotFound({ message: userText`There's no such file, or you can't see it` }),
					{ status: 404 },
				),
			),
		);
	},
	render: ForwardedOutsideRunPage.input.render,
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Page unavailable")).toBeVisible();
		await expect(canvas.queryByText("HTML preview")).toBeNull();
	},
});
