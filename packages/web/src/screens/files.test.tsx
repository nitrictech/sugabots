import type { WrittenFile } from "@sugabots/contracts";
import { NotFound } from "@sugabots/contracts/http";
import { userText } from "@sugabots/errors";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiAnswers, linear, mount, onWideScreen, projects, triager } from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";
import { FakeRequest, stubAttachmentUploads } from "@/lib/attachment-upload.test-support.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

const [teamProject, salesProject] = projects as [
	(typeof projects)[number],
	(typeof projects)[number],
];
const at = "2026-09-18T08:00:00.000Z";
/** A file Sales keeps, which the member may read. */
const salesPlan: WrittenFile = {
	id: "0199a3a0-0000-7000-8000-000000000f01",
	chatId: "0199a3a0-0000-7000-8000-000000000f02",
	kind: "markdown",
	title: "Sales plan",
	version: 1,
	createdBy: null,
	createdAt: at,
	updatedAt: at,
	content: "# Plan",
	shownVersion: { number: 1, author: null, createdAt: at },
};

beforeEach(() => {
	apiAnswers();
	client.api.files.listInProject.mockImplementation(
		({ params }: { params: { projectId: string } }) =>
			Effect.succeed(params.projectId === salesProject.id ? [salesPlan] : []),
	);
	client.api.files.get.mockReturnValue(Effect.succeed(salesPlan));
	client.api.files.versions.mockReturnValue(Effect.succeed([salesPlan.shownVersion]));
});

describe("uploading directly to Files", () => {
	beforeEach(stubAttachmentUploads);

	async function answerUpload(index: number, id: string = crypto.randomUUID()) {
		const { request, file } = await waitFor(() => {
			const request = FakeRequest.made[index];
			if (!(request?.body instanceof File)) throw new Error("Waiting for a file upload");
			return { request, file: request.body };
		});
		request.answer(201, {
			id,
			name: file.name,
			size: file.size,
			contentType: file.type || "application/octet-stream",
		});
		return request;
	}

	it("shows a mixed drop made while the bot's files are loading, including nested folders and later batches", async () => {
		const report = new File(["report"], "Report.pdf");
		const notes = (fullPath: string) => ({
			isFile: true,
			isDirectory: false,
			fullPath,
			file: (read: FileCallback) => read(new File([fullPath], "Notes.txt")),
		});
		function folder(...batches: unknown[][]) {
			return {
				isDirectory: true,
				createReader: () => ({
					readEntries: (read: (batch: unknown[]) => void) => read(batches.shift() ?? []),
				}),
			};
		}
		const reports = folder(
			[notes("/Reports/Notes.txt")],
			[folder([notes("/Reports/Q4/Notes.txt")])],
		);
		client.api.files.create.mockReturnValue(Effect.succeed({ fileId: salesPlan.id }));
		client.api.files.listInProject
			.mockReturnValueOnce(Effect.never)
			.mockReturnValue(Effect.succeed([{ ...salesPlan, title: "Reports/Q4/Notes.txt" }]));
		mount(`/suga/bots/${linear.handle}/files`);
		const loading = await screen.findByRole("status", { name: "Loading files" });
		fireEvent.drop(loading, {
			dataTransfer: {
				types: ["Files"],
				items: [
					{ kind: "file", webkitGetAsEntry: () => reports },
					{ kind: "file", getAsFile: () => report },
				],
			},
		});

		for (let index = 0; index < 3; index++) {
			const request = await answerUpload(index);
			expect(request.url).toContain(`/projects/${linear.defaultProjectId}/uploads`);
		}
		await screen.findByText("Uploaded 3 files");
		await screen.findByText("Reports/Q4/Notes.txt");
		expect(client.api.files.create).toHaveBeenCalledTimes(3);
		for (const title of ["Reports/Notes.txt", "Reports/Q4/Notes.txt", undefined]) {
			expect(client.api.files.create).toHaveBeenCalledWith({
				params: { projectId: linear.defaultProjectId },
				payload: { kind: "upload", uploadId: expect.any(String), title },
			});
		}
	});

	it("keeps uploading after one save fails and removes its unused upload", async () => {
		const failed = new File(["one"], "refused.csv");
		const next = new File(["two"], "saved.csv");
		const failedId = crypto.randomUUID();
		client.api.files.create
			.mockReturnValueOnce(Effect.fail(new NotFound({ message: userText`File unavailable` })))
			.mockReturnValue(Effect.succeed({ fileId: salesPlan.id }));
		client.api.chats.removeFile.mockReturnValue(Effect.void);
		mount(`/suga/projects/${salesProject.slug}/files`);
		const row = await screen.findByText(salesPlan.title);
		fireEvent.drop(row, { dataTransfer: { types: ["Files"], files: [failed] } });
		await waitFor(() => expect(FakeRequest.made).toHaveLength(1));
		fireEvent.change(screen.getByLabelText("Files to upload"), { target: { files: [next] } });
		await answerUpload(0, failedId);
		await answerUpload(1);

		const error = await screen.findByRole("alert");
		expect(error.textContent).toContain("refused.csv");
		expect(error.textContent).toContain("File unavailable");
		expect(error.textContent).toContain("Uploaded 1 file. 1 failed.");
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId: salesProject.id, fileId: failedId },
		});
	});

	it("cancels active and queued files and accepts a new folder selection", async () => {
		client.api.files.create.mockReturnValue(Effect.succeed({ fileId: salesPlan.id }));
		mount(`/suga/projects/${salesProject.slug}/files`);
		const picker = await screen.findByLabelText("Files to upload");
		fireEvent.change(picker, { target: { files: [new File(["first"], "first.csv")] } });
		await waitFor(() => expect(FakeRequest.made).toHaveLength(1));
		act(() => FakeRequest.made[0]?.progress(1, 2));
		const progress = screen.getByRole("progressbar", { name: "Upload progress" });
		expect(Number(progress.getAttribute("aria-valuenow"))).toBeGreaterThan(0);
		fireEvent.change(picker, { target: { files: [new File(["second"], "second.csv")] } });
		await screen.findByText(/0 of 2 saved/);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		const report = new File(["sales"], "report.csv");
		Object.defineProperty(report, "webkitRelativePath", { value: "  Q4\tReports/report.csv" });
		fireEvent.change(screen.getByLabelText("Folders to upload"), { target: { files: [report] } });
		expect((await answerUpload(1, salesPlan.id)).body).toBe(report);
		expect(FakeRequest.made[0]?.aborted).toBe(true);
		await screen.findByText("Uploaded 1 file");
		expect(client.api.files.create).toHaveBeenCalledExactlyOnceWith({
			params: { projectId: salesProject.id },
			payload: { kind: "upload", uploadId: salesPlan.id, title: "Q4 Reports/report.csv" },
		});
	});

	it("interrupts a pending save and refreshes Files in case the server already saved it", async () => {
		const uploadId = crypto.randomUUID();
		const file = new File(["sales"], "sales.csv", { type: "text/csv" });
		client.api.files.create.mockReturnValue(Effect.never);
		client.api.chats.removeFile.mockReturnValue(Effect.void);
		mount(`/suga/projects/${salesProject.slug}/files`);
		await screen.findByText(salesPlan.title);
		fireEvent.change(screen.getByLabelText("Files to upload"), { target: { files: [file] } });
		await answerUpload(0, uploadId);
		await waitFor(() => expect(client.api.files.create).toHaveBeenCalled());
		client.api.files.listInProject.mockReturnValue(
			Effect.succeed([
				{
					...salesPlan,
					id: uploadId,
					chatId: null,
					kind: "upload",
					title: file.name,
					original: { name: file.name, contentType: file.type, size: file.size },
				},
			]),
		);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await screen.findByText(/Upload canceled/);
		expect(client.api.chats.removeFile).toHaveBeenCalledWith({
			params: { projectId: salesProject.id, fileId: uploadId },
		});
		await screen.findByText("sales.csv");
	});

	it("prevents the browser from opening dropped files in a read-only project without uploading them", async () => {
		apiAnswers({ role: "viewer" });
		mount(`/suga/projects/${salesProject.slug}/files`);
		const row = await screen.findByText(salesPlan.title);
		const dataTransfer = { types: ["Files"], files: [new File(["notes"], "notes.txt")] };
		fireEvent.dragEnter(row, { dataTransfer });
		expect(screen.queryByText(/Drop files and folders/)).toBeNull();
		expect(fireEvent.drop(row, { dataTransfer })).toBe(false);
		expect(screen.queryByRole("button", { name: "New file" })).toBeNull();
		expect(FakeRequest.made).toHaveLength(0);
	});
});

describe("switching projects and bots on the rail from Files", () => {
	it("shows the next project's files without the previous project's filter", async () => {
		onWideScreen();
		const agenda = {
			...salesPlan,
			id: "0199a3a0-0000-7000-8000-000000000f03",
			title: "Team agenda",
		};
		client.api.files.listInProject.mockImplementation(
			({ params }: { params: { projectId: string } }) =>
				Effect.succeed(params.projectId === teamProject.id ? [agenda] : [salesPlan]),
		);
		mount(`/suga/projects/${salesProject.slug}/files`);
		fireEvent.change(await screen.findByRole("searchbox", { name: "Filter files" }), {
			target: { value: "Sales" },
		});

		const rail = screen.getByRole("navigation", { name: "Projects and bots" });
		fireEvent.click(within(rail).getByRole("link", { name: teamProject.name }));

		await screen.findByText(agenda.title);
	});

	it.each([
		{ picker: "Word, PowerPoint or Markdown file", menuDisabled: true },
		{ picker: "Files to upload", menuDisabled: false },
	])(
		"cancels a pending upload from $picker when switching bots",
		async ({ picker, menuDisabled }) => {
			onWideScreen();
			stubAttachmentUploads();
			mount(`/suga/bots/${linear.handle}/files`);
			fireEvent.change(await screen.findByLabelText(picker), {
				target: { files: [new File([], "Report.docx")] },
			});
			await waitFor(() => expect(FakeRequest.made).toHaveLength(1));
			for (const action of screen.getAllByRole("button", { name: "New file" })) {
				expect(action).toHaveProperty("disabled", menuDisabled);
			}

			const rail = screen.getByRole("navigation", { name: "Projects and bots" });
			fireEvent.click(within(rail).getByRole("link", { name: triager.name }));

			await screen.findByText(`No files from ${triager.name} yet`);
			expect(FakeRequest.made[0]?.aborted).toBe(true);
			for (const action of screen.getAllByRole("button", { name: "New file" })) {
				expect(action).toHaveProperty("disabled", false);
			}
		},
	);
});

describe("a file opened by its address", () => {
	it("shows a file among its own project's files", async () => {
		mount(`/suga/projects/${salesProject.slug}/files/${salesPlan.id}`);

		await screen.findByRole("heading", { name: salesPlan.title });
		expect(document.title).toBe("Sales plan - Suga Workspace");
	});

	it("lets the owner view and delete a picture after bot deletion without offering edits", async () => {
		const archived = {
			...linear,
			deleted: true,
			permissions: {
				...linear.permissions,
				talk: false,
				resources: { ...linear.permissions.resources, editFiles: false, deleteFiles: true },
			},
		};
		const original = { name: "Plan.png", size: 123, contentType: "image/png" };
		const image = {
			...salesPlan,
			kind: "upload",
			title: original.name,
			original,
			shownVersion: { ...salesPlan.shownVersion, original },
		};
		client.api.bots.list.mockReturnValue(Effect.succeed([archived]));
		client.api.files.listInProject.mockReturnValue(Effect.succeed([image]));
		client.api.files.get.mockReturnValue(Effect.succeed(image));
		mount(`/suga/bots/${linear.handle}/files/${image.id}`);

		await screen.findByRole("button", { name: "Open Plan.png" });
		fireEvent.click(screen.getByRole("button", { name: "File actions" }));
		await screen.findByRole("menuitem", { name: "Delete" });
		expect(screen.queryByRole("menuitem", { name: "Rename file" })).toBeNull();
	});

	it("reads the saved slides at an earlier version's address without joining the live deck", async () => {
		const deckAt = (number: number, heading: string): WrittenFile => ({
			...salesPlan,
			kind: "slides",
			title: "Launch deck",
			version: 2,
			shownVersion: { ...salesPlan.shownVersion, number },
			content: `<section data-slide data-layout="title"><div data-slide-body><div data-slide-box data-role="title"><h1>${heading}</h1></div></div></section>`,
		});
		const current = deckAt(2, "Launch review");
		const earlier = deckAt(1, "Launch draft");
		client.api.files.listInProject.mockReturnValue(Effect.succeed([current]));
		client.api.files.get.mockReturnValue(Effect.succeed(current));
		client.api.files.getVersion.mockReturnValue(Effect.succeed(earlier));
		client.api.files.versions.mockReturnValue(
			Effect.succeed([current.shownVersion, earlier.shownVersion]),
		);
		const connect = vi.fn(WebSocket);
		vi.stubGlobal("WebSocket", connect);

		await import("./DeckDrawings.tsx");
		mount(`/suga/projects/${salesProject.slug}/files/${current.id}?version=1`);

		await screen.findByRole("heading", { name: "Launch draft" });
		expect(document.title).toBe("Launch deck (v1) - Suga Workspace");
		await act(vi.dynamicImportSettled);
		expect(connect.mock.calls.map(([url]) => new URL(url).pathname)).not.toContain(
			`/api/files/${current.id}/live`,
		);
	});

	it("loads the HTML from a webhook run only on request", async () => {
		const page: WrittenFile = {
			...salesPlan,
			kind: "html",
			outsideRun: "webhook",
			content: "<p>Sales figures</p>",
		};
		client.api.files.get.mockReturnValue(Effect.succeed(page));
		mount(`/suga/projects/${salesProject.slug}/files/${page.id}`);

		await screen.findByText("Written by a run started by a webhook.");
		expect(screen.queryByTitle(page.title)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Load page" }));
		expect(await screen.findByTitle(page.title)).toHaveProperty("tagName", "IFRAME");
		expect(screen.getByText("Written by a run started by a webhook.")).toBeTruthy();
	});

	it("is not shown under another project, whose link and Delete it is not", async () => {
		mount(`/suga/projects/${teamProject.slug}/files/${salesPlan.id}`);

		await screen.findByText("File not found");
		expect(screen.queryByRole("heading", { name: salesPlan.title })).toBeNull();
		expect(document.title).toBe("File not found - Suga Workspace");
	});
});

describe("renaming an open file", () => {
	it("updates the tab when the new name is saved", async () => {
		mount(`/suga/projects/${salesProject.slug}/files/${salesPlan.id}`);
		fireEvent.click(await screen.findByRole("button", { name: `${salesPlan.title}, rename file` }));
		const renamed = { ...salesPlan, title: "Sales forecast" };
		client.api.files.rename.mockReturnValue(Effect.void);
		client.api.files.get.mockReturnValue(Effect.succeed(renamed));
		client.api.files.listInProject.mockReturnValue(Effect.succeed([renamed]));

		const input = screen.getByRole("textbox", { name: "File name" });
		fireEvent.change(input, { target: { value: renamed.title } });
		expect(document.title).toContain(salesPlan.title);
		fireEvent.keyDown(input, { key: "Enter" });

		await screen.findByRole("heading", { name: renamed.title });
		expect(document.title).toBe("Sales forecast - Suga Workspace");
	});

	it("shows the file as gone when it was deleted before the rename", async () => {
		mount(`/suga/projects/${salesProject.slug}/files/${salesPlan.id}`);
		fireEvent.click(await screen.findByRole("button", { name: `${salesPlan.title}, rename file` }));
		const deleted = new NotFound({ message: userText`There's no such file, or you can't see it` });
		client.api.files.rename.mockReturnValue(Effect.fail(deleted));
		client.api.files.get.mockReturnValue(Effect.fail(deleted));

		const input = screen.getByRole("textbox", { name: "File name" });
		fireEvent.change(input, { target: { value: "Sales forecast" } });
		fireEvent.keyDown(input, { key: "Enter" });

		await screen.findByText("File not found");
		expect(screen.queryByText("There's no such file, or you can't see it")).toBeNull();
	});
});
