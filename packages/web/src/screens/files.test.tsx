import type { WrittenFile } from "@sugabots/contracts";
import { NotFound } from "@sugabots/contracts/http";
import { userText } from "@sugabots/errors";
import { act, fireEvent, screen, within } from "@testing-library/react";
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

	it("cancels a pending upload when switching bots", async () => {
		onWideScreen();
		stubAttachmentUploads();
		mount(`/suga/bots/${linear.handle}/files`);
		fireEvent.change(await screen.findByLabelText("Word, PowerPoint or Markdown file"), {
			target: { files: [new File([], "Report.docx")] },
		});
		for (const action of screen.getAllByRole("button", { name: "New file" })) {
			expect(action).toHaveProperty("disabled", true);
		}

		const rail = screen.getByRole("navigation", { name: "Projects and bots" });
		fireEvent.click(within(rail).getByRole("link", { name: triager.name }));

		await screen.findByText(`No files from ${triager.name} yet`);
		expect(FakeRequest.made[0]?.aborted).toBe(true);
		for (const action of screen.getAllByRole("button", { name: "New file" })) {
			expect(action).toHaveProperty("disabled", false);
		}
	});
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
