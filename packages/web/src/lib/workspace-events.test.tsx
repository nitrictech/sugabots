import { type Project, streamEvent, type WrittenFile } from "@sugabots/contracts";
import { NotFound, Unauthorized } from "@sugabots/contracts/http";
import { userText } from "@sugabots/errors";
import { act, screen, waitFor } from "@testing-library/react";
import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	apiAnswers,
	bots,
	controlledEventStream,
	juno,
	linear,
	mount,
	pendingAnswer,
	projects,
	sam,
	workspace,
} from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

/**
 * What the workspace's and the member's own streams keep fresh, as the
 * member sees it: each event is scripted onto a stream the app follows.
 */

beforeEach(() => {
	apiAnswers();
});

/** From now on the API says the member is a viewer, who may make nothing. */
function demotedToViewer() {
	client.api.workspaceAccess.mockReturnValue(
		Effect.succeed({
			role: "viewer",
			permissions: {
				createProjects: false,
				createBots: false,
				updateWorkspace: false,
				manageProviders: false,
				manageMembers: false,
				chooseSystemModel: false,
				manageUsage: false,
				manageAdmins: false,
				handOverOwnership: false,
				deleteWorkspace: false,
			},
		}),
	);
}

describe("the workspace's stream", () => {
	it("applies a role change even while a sidebar read is pending", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount("/suga/projects");
		await screen.findAllByRole("button", { name: "New project" });

		const held = pendingAnswer();
		client.api.chats.attention.mockReturnValueOnce(held.effect);
		updates.emit(streamEvent("chat.changed", { chatId: "0199a3a0-0000-7000-8000-0000000003b1" }));
		demotedToViewer();
		updates.emit(streamEvent("reach.changed", { about: { kind: "membership", memberId: sam.id } }));

		await waitFor(() =>
			expect(screen.queryAllByRole("button", { name: "New project" })).toHaveLength(0),
		);
		held.answer(Effect.succeed({ waitingApprovals: 0, unreadForYou: 0 }));
	});

	it.each(["ready", "reset"] as const)(
		"fetches the projects and what the member may do again on %s",
		async (restart) => {
			const updates = controlledEventStream();
			client.events.workspace.mockReturnValue(updates.stream);
			mount("/suga/projects");
			await screen.findAllByRole("button", { name: "New project" });

			const [listed] = projects;
			if (!listed) throw new Error("The fixtures have no project");
			const missed: Project = {
				...listed,
				id: "0199a3a0-0000-7000-8000-0000000000a9",
				workspaceId: workspace.id,
				name: "Made while away",
				slug: "made-while-away",
			};
			client.api.projects.list.mockReturnValue(Effect.succeed([...projects, missed]));
			demotedToViewer();
			updates.emit(streamEvent(restart));

			await waitFor(() => expect(screen.getAllByText("Made while away").length).toBeGreaterThan(0));
			await waitFor(() =>
				expect(screen.queryAllByRole("button", { name: "New project" })).toHaveLength(0),
			);
		},
	);
	/** The workspace's stream, which the server ends for good with `refuse`. */
	function refusableWorkspaceStream() {
		const { promise: refusal, reject: refuse } = Promise.withResolvers<never>();
		client.events.workspace.mockReturnValue({
			// biome-ignore lint/correctness/useYield: a stream the server refuses yields nothing.
			async *[Symbol.asyncIterator]() {
				await refusal;
			},
			close: vi.fn(),
		});
		return refuse;
	}

	it("removes management controls when another Manager revokes access", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount(`/suga/bots/${linear.handle}/settings`);
		await screen.findByRole("button", { name: "Add Manager" });
		expect(screen.queryByRole("button", { name: "Remove yourself as Manager" })).toBeNull();

		client.api.bots.list.mockReturnValue(
			Effect.succeed(
				bots.map((bot) =>
					bot.id === linear.id
						? { ...bot, permissions: { ...bot.permissions, update: false, delete: false } }
						: bot,
				),
			),
		);
		updates.emit(streamEvent("bot.changed", { botId: linear.id }));

		await waitFor(() => expect(screen.queryByRole("button", { name: "Add Manager" })).toBeNull());
		expect(screen.getByRole("textbox", { name: "Instructions" }).hasAttribute("readonly")).toBe(
			true,
		);
	});

	it("shows a new Manager when access changes while the first list is loading", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		const first = pendingAnswer();
		const manager = { ...sam, memberId: sam.id };
		client.api.bots.listManagers
			.mockReturnValueOnce(first.effect)
			.mockReturnValue(Effect.succeed([manager, { ...juno, memberId: juno.id }]));
		mount(`/suga/bots/${linear.handle}/settings`);
		await waitFor(() => expect(client.api.bots.listManagers).toHaveBeenCalled());

		await act(async () => {
			updates.emit(streamEvent("member.changed", { memberId: juno.id }));
			updates.emit(streamEvent("reach.changed", { about: { kind: "workspace" } }));
		});
		first.answer(Effect.succeed([manager]));

		await screen.findByRole("button", { name: "Remove Juno as Manager" });
	});

	it("shows an open file as gone once someone deletes it", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		const [project] = projects;
		if (!project) throw new Error("The fixtures have no project");
		const at = "2026-09-18T08:00:00.000Z";
		const plan: WrittenFile = {
			id: "0199a3a0-0000-7000-8000-000000000f01",
			chatId: null,
			kind: "markdown",
			title: "Sales plan",
			version: 1,
			createdBy: null,
			createdAt: at,
			updatedAt: at,
			content: "# Plan",
			shownVersion: { number: 1, author: null, createdAt: at },
		};
		client.api.files.listInProject.mockReturnValue(Effect.succeed([plan]));
		client.api.files.get.mockReturnValue(Effect.succeed(plan));
		client.api.files.versions.mockReturnValue(Effect.succeed([plan.shownVersion]));
		mount(`/suga/projects/${project.slug}/files/${plan.id}`);
		await screen.findByRole("heading", { name: plan.title });

		client.api.files.listInProject.mockReturnValue(Effect.succeed([]));
		client.api.files.get.mockReturnValue(
			Effect.fail(new NotFound({ message: userText`There's no such file, or you can't see it` })),
		);
		// Deleting a file says so with the workspace-wide reach change.
		updates.emit(streamEvent("reach.changed", { about: { kind: "workspace" } }));

		await screen.findByText("File not found");
		expect(screen.queryByRole("heading", { name: plan.title })).toBeNull();
	});

	it("asks again which workspaces and projects the member reaches once it says they reach it no more", async () => {
		const refuse = refusableWorkspaceStream();
		mount("/suga/projects");
		await screen.findAllByRole("button", { name: "New project" });
		const asked = {
			workspaces: client.api.workspaces.list.mock.calls.length,
			projects: client.api.projects.list.mock.calls.length,
			standing: client.api.workspaceAccess.mock.calls.length,
		};

		refuse(new NotFound({ message: userText`No such workspace` }));

		await waitFor(() => {
			expect(client.api.workspaces.list.mock.calls.length).toBeGreaterThan(asked.workspaces);
			expect(client.api.projects.list.mock.calls.length).toBeGreaterThan(asked.projects);
			expect(client.api.workspaceAccess.mock.calls.length).toBeGreaterThan(asked.standing);
		});
	});

	it("asks about the member's session again once it ends with it", async () => {
		const refuse = refusableWorkspaceStream();
		const refresh = vi.fn(async () => {});
		mount("/suga/projects", { refresh });
		await screen.findAllByRole("button", { name: "New project" });

		refuse(new Unauthorized({ message: userText`Invalid or expired session` }));

		await waitFor(() => expect(refresh).toHaveBeenCalled());
	});
});

describe("the member's own stream", () => {
	it.each(["ready", "reset"] as const)(
		"asks for what waits on the member again on %s",
		async (restart) => {
			const own = controlledEventStream();
			client.events.me.mockReturnValue(own.stream);
			mount("/suga/projects");
			await waitFor(() => expect(client.api.chats.attention).toHaveBeenCalled());
			const asked = client.api.chats.attention.mock.calls.length;

			own.emit(streamEvent(restart));

			await waitFor(() =>
				expect(client.api.chats.attention.mock.calls.length).toBeGreaterThan(asked),
			);
		},
	);
});
