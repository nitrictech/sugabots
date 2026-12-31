import {
	type ApprovalRequest,
	type CurrentUser,
	type ListedRun,
	type ModelProvider,
	type ProviderModel,
	streamEvent,
} from "@sugabots/contracts";
import {
	DiscoveryCredentialsRejected,
	DiscoveryUnavailable,
	DiscoveryUnreachable,
} from "@sugabots/contracts/errors/providers";
import { EmailUnverified } from "@sugabots/contracts/errors/workspace";
import { BadRequest, Conflict, Forbidden, InternalServerError } from "@sugabots/contracts/http";
import { listedChat, testWorkspacePermissions } from "@sugabots/contracts/testing";
import { type DomainError, toPublicError, UserText, userText } from "@sugabots/errors";
import { failureForStatus } from "@sugabots/sdk";
import { createMemoryHistory } from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Effect } from "effect";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
	apiAnswers,
	bots,
	chatWith,
	compaction,
	controlledEventStream,
	juno,
	linear,
	MODELS,
	modelProviders,
	mount,
	onWideScreen,
	open,
	pendingAnswer,
	personalAssistant,
	projects,
	research,
	sam,
	serveProjectRuns,
	settingsOpenIn,
	systemBots,
	TestApp,
	triager,
	workspace,
	writeDraft,
} from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";
import { createQueryClient } from "@/lib/query.ts";
import { chooseWorkspace, workspacesQuery } from "@/lib/workspace.ts";
import { testProjectMember } from "@/projects.test-support.ts";
import { createAppRouter } from "@/router.tsx";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

const linearPage = `/suga/bots/${linear.handle}`;

beforeEach(() => {
	apiAnswers();
	document.documentElement.classList.remove("dark");
	localStorage.clear();
	chooseWorkspace(workspace.id);
});

/** Opens the workspace's menu from yours, at the foot of the sidebar. */
async function openWorkspaceMenu(name = workspace.name) {
	const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
	fireEvent.click(await within(sidebar).findByRole("button", { name: /^Account:/ }));
	fireEvent.click(await screen.findByRole("menuitem", { name }));
}

/** jsdom exposes both triggers. Use the one beside the list, away from the header and sidebar. */
async function listButton(name: string) {
	const controls = await screen.findByRole("group", { name: "List controls" });
	return within(controls).findByRole("button", { name });
}

describe("the shell", () => {
	it("ignores a panel name it does not know rather than failing the route", async () => {
		// `bot` and `history` were panels until the design made a bot a page
		// of its own and the chats list the history. A link from then lands in
		// the app rather than in an error.
		mount(`${linearPage}?panel=bot`);

		await screen.findByRole("main");
		expect(screen.queryByRole("complementary", { name: "Panel" })).toBeNull();
	});
});

describe("the workspace choice", () => {
	const other = {
		id: "0199a3a0-0000-7000-8000-0000000000f9",
		name: "Nitric",
		slug: "nitric",
		setUpAt: "2026-09-01T00:00:00.000Z",
	};

	it("keeps a workspace choice in memory when storage is unavailable", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
			throw new Error("Storage disabled");
		});
		const { router } = mount(linearPage);
		await screen.findByRole("navigation", { name: "Sidebar" });

		chooseWorkspace(other.id);
		await router.navigate({ to: "/" });

		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/nitric(\/|$)/));
		setItem.mockRestore();
	});

	it("follows workspace choices made in another tab", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		const { router } = mount(linearPage);
		await screen.findByRole("navigation", { name: "Sidebar" });
		localStorage.setItem("sugabots-workspace", other.id);

		window.dispatchEvent(
			new StorageEvent("storage", { key: "sugabots-workspace", newValue: other.id }),
		);
		await router.navigate({ to: "/" });

		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/nitric(\/|$)/));
	});

	it("switches from Admin to Member controls and remembers the selected workspace", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		client.api.workspaceAccess.mockImplementation(({ params }) => {
			const role = params.workspace === workspace.id ? "admin" : "editor";
			return Effect.succeed({ role, permissions: testWorkspacePermissions(role) });
		});
		const { router } = mount(linearPage);

		await openWorkspaceMenu();
		await screen.findByRole("menuitem", { name: "Workspace settings" });
		fireEvent.click(await screen.findByRole("menuitem", { name: other.name }));

		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/nitric(\/|$)/));
		expect(localStorage.getItem("sugabots-workspace")).toBe(other.id);
		await openWorkspaceMenu(other.name);
		await screen.findByRole("menuitem", { name: "New workspace" });
		expect(screen.queryByRole("menuitem", { name: "Workspace settings" })).toBeNull();
		expect(screen.queryByRole("menuitem", { name: "Invite members" })).toBeNull();
	});

	it("sets up a new workspace from your menu with the first run's steps", async () => {
		client.api.workspaces.create.mockImplementation(() => {
			client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
			return Effect.succeed(other);
		});
		const { router } = mount(linearPage);

		const name = await startNewWorkspace(router);
		expect(document.title).toBe("Name your workspace - Sugabots");
		expect((name as HTMLInputElement).value).toBe("");
		fireEvent.change(name, { target: { value: " Nitric " } });
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));

		await screen.findByRole("heading", { name: "Connect a provider" });
		expect(document.title).toBe("Connect a provider - Sugabots");
		expect(client.api.workspaces.create).toHaveBeenCalledWith({
			payload: expect.objectContaining({ name: "Nitric", slug: "nitric" }),
		});
		expect(localStorage.getItem("sugabots-workspace")).toBe(other.id);
		expect(router.state.location.search).toEqual({ workspace: "nitric" });
	});

	it("keeps somebody with no workspace out of the shell, setting one up with nowhere to cancel to", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([]));
		client.api.workspaces.create.mockImplementation(() => {
			client.api.workspaces.list.mockReturnValue(Effect.succeed([other]));
			return Effect.succeed(other);
		});
		const { router } = mount(linearPage);

		const name = await screen.findByLabelText("Workspace name");
		await waitFor(() => expect(router.state.location.pathname).toBe("/workspace-setup"));
		expect(screen.queryByRole("navigation", { name: "Workspace" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
		fireEvent.change(name, { target: { value: "Nitric" } });
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));

		await screen.findByRole("heading", { name: "Connect a provider" });
		expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
	});

	it("takes somebody who may finish an unfinished workspace's setup back into it", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([{ ...workspace, setUpAt: null }]));
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(
			Effect.succeed([{ ...personalAssistant, model: "switched-off" }]),
		);
		const { router } = mount("/");

		await screen.findByRole("heading", { name: "Connect a provider" });
		expect(router.state.location.pathname).toBe("/workspace-setup");
		expect(router.state.location.search).toEqual({ workspace: workspace.slug });
	});

	it("finishes an unfinished workspace's setup into its chat, not back into setup", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([{ ...workspace, setUpAt: null }]));
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(Effect.succeed([personalAssistant]));
		const made = firstBotMade("Chief");
		client.api.workspaceSetup.complete.mockImplementation(() => {
			client.api.workspaces.list.mockReturnValue(
				Effect.succeed([{ ...workspace, setUpAt: "2026-10-09T00:00:00.000Z" }]),
			);
			return Effect.void;
		});
		const { router } = mount("/");

		fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Chief" } });
		fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
		fireEvent.click(await screen.findByRole("button", { name: "Skip for now" }));
		fireEvent.click(await screen.findByRole("button", { name: "Start talking" }));

		await screen.findByRole("navigation", { name: "Sidebar" });
		expect(router.state.location.pathname.startsWith(`/suga/bots/${made.handle}`)).toBe(true);
	});

	it("says so, rather than opening an unfinished workspace, when it cannot tell who may finish it", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([{ ...workspace, setUpAt: null }]));
		client.api.workspaceAccess.mockReturnValueOnce(
			Effect.fail(new Forbidden({ message: userText`Unavailable` })),
		);
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(
			Effect.succeed([{ ...personalAssistant, model: "switched-off" }]),
		);
		const { router } = mount(`/${workspace.slug}`);

		fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
		expect(screen.queryByRole("navigation", { name: "Sidebar" })).toBeNull();

		await screen.findByRole("heading", { name: "Connect a provider" });
		expect(router.state.location.pathname).toBe("/workspace-setup");
	});

	it.each([
		{
			opened: "through the setup link",
			address: "/workspace-setup?workspace=suga",
			landsAt: "/suga",
			unfinished: workspace,
			alongside: [],
		},
		{
			opened: "at one of its pages",
			address: linearPage,
			landsAt: linearPage,
			unfinished: workspace,
			alongside: [],
		},
		{
			opened: "from the root, beside their own",
			address: "/",
			landsAt: "/nitric",
			unfinished: other,
			alongside: [workspace],
		},
	])(
		"opens an unfinished workspace as it is $opened, for somebody invited part way",
		async ({ address, landsAt, unfinished, alongside }) => {
			apiAnswers({ role: "editor" });
			client.api.workspaces.list.mockReturnValue(
				Effect.succeed([...alongside, { ...unfinished, setUpAt: null }]),
			);
			chooseWorkspace(unfinished.id);
			const { router } = mount(address);

			await screen.findByRole("navigation", { name: "Sidebar" });
			await waitFor(() => expect(router.state.location.pathname.startsWith(landsAt)).toBe(true));
			expect(screen.queryByRole("heading", { name: "Connect a provider" })).toBeNull();
		},
	);

	it("cancels an unfinished workspace's setup into another workspace, keeping it for an admin, who may not delete it", async () => {
		const unfinished = { ...other, setUpAt: null };
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, unfinished]));
		const { router } = mount(`/${unfinished.slug}`);

		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/suga(\/|$)/));
		expect(client.api.workspaces.delete).not.toHaveBeenCalled();
	});

	it("opens a workspace that is set up from the root, rather than the one being set up", async () => {
		const unfinished = { ...other, setUpAt: null };
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, unfinished]));
		chooseWorkspace(unfinished.id);
		const { router } = mount("/");

		await screen.findByRole("navigation", { name: "Sidebar" });
		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/suga(\/|$)/));
	});

	it("comes back to a workspace whose save a reload interrupted", async () => {
		// A new workspace's Personal Assistant has no model yet.
		client.api.bots.list.mockReturnValue(Effect.succeed([{ ...personalAssistant, model: null }]));
		client.api.workspaces.list.mockReturnValue(Effect.succeed([]));
		client.api.workspaces.create.mockReturnValue(Effect.never);
		const { router } = mount("/workspace-setup");
		fireEvent.change(await screen.findByLabelText("Workspace name"), {
			target: { value: "Nitric" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));
		await waitFor(() => expect(router.state.location.search).toEqual({ workspace: "nitric" }));

		// The server saves it while the page reloads.
		cleanup();
		client.api.workspaces.list.mockReturnValue(Effect.succeed([other]));
		mount(router.state.location.href);

		await screen.findByRole("heading", { name: "Connect a provider" });
		expect(client.api.workspaces.create).toHaveBeenCalledOnce();
	});

	it("picks setting up a new workspace back up after a reload", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		mount("/workspace-setup?workspace=nitric");

		await screen.findByRole("button", { name: "Cancel" });
		await waitFor(() => expect(localStorage.getItem("sugabots-workspace")).toBe(other.id));
		expect(screen.queryByRole("heading", { name: "Name your workspace" })).toBeNull();
		expect(client.api.workspaces.create).not.toHaveBeenCalled();
	});

	it("keeps a workspace whose setup is finished when its owner cancels setting it up", async () => {
		// Setup reached by its address, from a bookmark or Back, for a workspace set up since.
		apiAnswers({ role: "owner" });
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		const { router } = mount("/workspace-setup?workspace=nitric");

		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));

		await waitFor(() => expect(router.state.location.pathname).not.toBe("/workspace-setup"));
		expect(client.api.workspaces.delete).not.toHaveBeenCalled();
	});

	it("asks before leaving a workspace made but not set up", async () => {
		client.api.workspaces.list.mockReturnValue(
			Effect.succeed([workspace, { ...other, setUpAt: null }]),
		);
		const { router } = mount("/workspace-setup?workspace=nitric");
		await screen.findByRole("button", { name: "Cancel" });

		void router.navigate({ to: linearPage });
		const dialog = await screen.findByRole("dialog", { name: "Leave setup?" });
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Leave setup?" })).toBeNull());
		expect(router.state.location.pathname).toBe("/workspace-setup");

		void router.navigate({ to: linearPage });
		fireEvent.click(
			within(await screen.findByRole("dialog", { name: "Leave setup?" })).getByRole("button", {
				name: "Leave",
			}),
		);
		await waitFor(() => expect(router.state.location.pathname).toBe(linearPage));
		expect(client.api.workspaces.delete).not.toHaveBeenCalled();
	});

	it("cancels back to the page it came from before making one", async () => {
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		const { router } = mount(linearPage);

		await startNewWorkspace(router);
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		await waitFor(() => expect(router.state.location.pathname).toBe(linearPage));
		expect(client.api.workspaces.create).not.toHaveBeenCalled();
	});

	it("deletes the workspace it made when its owner cancels, and goes back to where it came from", async () => {
		apiAnswers({ role: "owner" });
		const made = { ...other, setUpAt: null };
		client.api.workspaces.create.mockImplementation(() => {
			client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, made]));
			return Effect.succeed(made);
		});
		client.api.workspaces.delete.mockReturnValue(Effect.void);
		const { router } = mount(linearPage);

		fireEvent.change(await startNewWorkspace(router), { target: { value: "Nitric" } });
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));
		await screen.findByRole("heading", { name: "Connect a provider" });
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		await waitFor(() => expect(router.state.location.pathname).toBe(linearPage));
		expect(client.api.workspaces.delete).toHaveBeenCalledWith({ params: { workspace: other.id } });
		expect(localStorage.getItem("sugabots-workspace")).toBe(workspace.id);
	});

	it("deletes an unfinished workspace when its owner cancels setting it up after a reload", async () => {
		apiAnswers({ role: "owner" });
		client.api.bots.list.mockReturnValue(Effect.succeed([{ ...personalAssistant, model: null }]));
		client.api.workspaces.list.mockReturnValue(
			Effect.succeed([workspace, { ...other, setUpAt: null }]),
		);
		client.api.workspaces.delete.mockReturnValue(Effect.void);
		const { router } = mount("/workspace-setup?workspace=nitric");

		await screen.findByRole("heading", { name: "Connect a provider" });
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

		await waitFor(() => expect(router.state.location.pathname).not.toBe("/workspace-setup"));
		expect(client.api.workspaces.delete).toHaveBeenCalledWith({ params: { workspace: other.id } });
	});

	it("lets the owner delete a workspace, then opens another", async () => {
		onWideScreen();
		apiAnswers({ role: "owner" });
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		client.api.workspaces.delete.mockImplementation(() => {
			client.api.workspaces.list.mockReturnValue(Effect.succeed([other]));
			return Effect.void;
		});
		const { router } = mount("/suga/settings");

		fireEvent.click(await screen.findByRole("button", { name: "Delete workspace" }));
		const dialog = await screen.findByRole("dialog", { name: `Delete ${workspace.name}?` });
		fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));

		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/nitric(\/|$)/));
		expect(client.api.workspaces.delete).toHaveBeenCalledWith({
			params: { workspace: workspace.id },
		});
	});

	it("offers an admin no way to delete the workspace", async () => {
		onWideScreen();
		mount("/suga/settings");

		await screen.findByRole("heading", { name: "Workspace settings" });
		await screen.findByRole("heading", { name: "Workspace settings" });
		expect(screen.queryByRole("button", { name: "Delete workspace" })).toBeNull();
	});

	it("says so when the address is already taken, and stays on the step without it", async () => {
		client.api.workspaces.create.mockReturnValue(
			Effect.fail(new Conflict({ message: userText`already exists` })),
		);
		const { router } = mount(linearPage);

		fireEvent.change(await startNewWorkspace(router), { target: { value: "Suga" } });
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));

		await screen.findByText("That workspace address is already taken.");
		screen.getByRole("heading", { name: "Name your workspace" });
		expect(router.state.location.search).toEqual({});
	});

	async function startNewWorkspace(router: ReturnType<typeof mount>["router"]) {
		await openWorkspaceMenu();
		fireEvent.click(await screen.findByRole("menuitem", { name: "New workspace" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/workspace-setup"));
		await screen.findByRole("heading", { name: "Name your workspace" });
		return screen.getByLabelText("Workspace name");
	}
});

describe("the workspace while the API is not answering", () => {
	/** What a request gets while a release restarts the API. */
	const notAnswering = () => Effect.die(new Error("Failed to fetch"));

	function mountDuringOutage() {
		const queries = createQueryClient();
		queries.setQueryDefaults(workspacesQuery.queryKey, { retryDelay: 0 });
		return mount(linearPage, { queries });
	}

	it("stays open when checking its workspaces again fails", async () => {
		const queries = createQueryClient();
		queries.setQueryDefaults(workspacesQuery.queryKey, { retry: false });
		mount(linearPage, { queries });
		await screen.findByRole("navigation", { name: "Sidebar" });

		client.api.workspaces.list.mockReturnValue(notAnswering());
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		await act(async () => {
			await expect(
				queries.refetchQueries({ queryKey: workspacesQuery.queryKey }, { throwOnError: true }),
			).rejects.toThrow("Failed to fetch");
			await vi.runOnlyPendingTimersAsync();
		});

		screen.getByRole("navigation", { name: "Sidebar" });
		expect(screen.queryByText("Couldn't load your workspace")).toBeNull();
	});

	it("says it is trying again for as long as it is, and opens once the API answers", async () => {
		client.api.workspaces.list.mockReturnValue(notAnswering());
		mountDuringOutage();
		await screen.findByText("Couldn't reach Sugabots");

		const checking = pendingAnswer();
		client.api.workspaces.list.mockReturnValue(checking.effect);
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		expect(await screen.findByRole("button", { name: "Trying again…" })).toHaveProperty(
			"disabled",
			true,
		);

		checking.answer(Effect.succeed([workspace]));
		await screen.findByRole("navigation", { name: "Sidebar" });
	});
});

describe("the sidebar", () => {
	it("lists assistants and pinned bots once, followed by projects and other usable bots", async () => {
		client.api.bots.list.mockReturnValue(
			Effect.succeed([
				{ ...linear, pinned: true, pinPosition: 1 },
				{ ...triager, pinned: false },
				{ ...personalAssistant, pinned: true, pinPosition: 0 },
			]),
		);
		mount("/suga/projects");

		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		const projects = within(sidebar).getByRole("group", { name: "Projects" });
		await within(projects).findByRole("link", { name: "Sales" });
		const pinned = within(sidebar).getByRole("group", { name: "Pinned" });
		await within(pinned).findByRole("link", { name: personalAssistant.name });
		expect(within(pinned).getByRole("link", { name: linear.name })).toBeTruthy();
		const others = within(sidebar).getByRole("group", { name: "Bots" });
		expect(within(others).getByRole("link", { name: triager.name })).toBeTruthy();
		const names = [personalAssistant.name, linear.name, "Suga-Team", "Sales", triager.name];
		const namesByLink = new Map(
			names.map((name) => [within(sidebar).getByRole("link", { name }), name]),
		);
		expect(
			within(sidebar)
				.getAllByRole("link")
				.filter((link) => namesByLink.has(link))
				.map((link) => namesByLink.get(link)),
		).toEqual(names);
	});

	it("shows a saved project pin and picks up an unpin from another device", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.me.mockReturnValueOnce(updates.stream);
		client.api.projects.setPinned.mockReturnValue(Effect.void);
		mount("/suga/projects");
		const pinned = within(await screen.findByRole("group", { name: "Pinned" }));
		const others = within(screen.getByRole("group", { name: "Projects" }));
		fireEvent.click(await others.findByRole("button", { name: "Options for Sales" }));
		const salesPinned = projects.map((project) =>
			project.slug === "sales" ? { ...project, pinPosition: 0 } : project,
		);
		client.api.projects.list.mockReturnValue(Effect.succeed(salesPinned));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Pin project" }));
		await pinned.findByRole("link", { name: "Sales" });
		expect(client.api.projects.setPinned).toHaveBeenCalledWith({
			params: { projectId: projects[1]?.id },
			payload: { pinned: true },
		});
		expect(others.queryByRole("link", { name: "Sales" })).toBeNull();

		client.api.projects.list.mockReturnValue(Effect.succeed(projects));
		updates.emit(streamEvent("pins.changed", { workspaceId: workspace.id, kind: "project" }));
		await others.findByRole("link", { name: "Sales" });
		expect(pinned.queryByRole("link", { name: "Sales" })).toBeNull();
	});

	it("lets a viewer open the chosen project's settings from another project", async () => {
		onWideScreen();
		apiAnswers({ role: "viewer" });
		const { router } = mount("/suga/projects/suga-team");
		fireEvent.click(await screen.findByRole("button", { name: "Options for Sales" }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Project settings" }));
		await waitFor(() =>
			expect(router.state.location.pathname).toBe("/suga/projects/sales/settings"),
		);
	});

	it("moves pins immediately, restores the saved order on failure and follows another device's move", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.me.mockReturnValueOnce(updates.stream);
		const saving = pendingAnswer();
		client.api.workspaces.movePin.mockReturnValue(saving.effect);
		const list = (projectPosition: number, botPosition: number) => {
			client.api.projects.list.mockReturnValue(
				Effect.succeed(
					projects.map((project) =>
						project.slug === "sales" ? { ...project, pinPosition: projectPosition } : project,
					),
				),
			);
			client.api.bots.list.mockReturnValue(
				Effect.succeed([{ ...linear, pinned: true, pinPosition: botPosition }]),
			);
		};
		list(0, 1);
		mount("/suga/projects");
		const pinned = within(await screen.findByRole("group", { name: "Pinned" }));
		const options = await pinned.findByRole("button", { name: `Options for ${linear.name}` });
		const first = () => pinned.getAllByRole("link")[0];
		const sales = await pinned.findByRole("link", { name: "Sales" });
		const bot = pinned.getByRole("link", { name: linear.name });
		expect(first()).toBe(sales);
		fireEvent.click(options);
		fireEvent.click(await screen.findByRole("menuitem", { name: "Move up" }));
		expect(first()).toBe(bot);
		await waitFor(() =>
			expect(client.api.workspaces.movePin).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				payload: {
					pin: { kind: "bot", id: linear.id },
					before: { kind: "project", id: projects[1]?.id },
				},
			}),
		);
		saving.answer(Effect.fail(new Forbidden({ message: userText`Unavailable` })));
		await screen.findByText("Couldn't save the new pin order. Try again.");
		expect(first()).toBe(sales);

		list(1, 0);
		updates.emit(streamEvent("pins.changed", { workspaceId: workspace.id, kind: "project" }));
		updates.emit(streamEvent("pins.changed", { workspaceId: workspace.id, kind: "bot" }));
		await waitFor(() => expect(first()).toBe(bot));
	});

	it("leaves a pinned bot in place if the server refuses to unpin it", async () => {
		onWideScreen();
		client.api.bots.unpin.mockReturnValue(
			Effect.fail(new Forbidden({ message: userText`Unavailable` })),
		);
		mount("/suga/projects");
		const pinned = within(await screen.findByRole("group", { name: "Pinned" }));
		fireEvent.click(await pinned.findByRole("button", { name: `Options for ${linear.name}` }));
		fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin bot" }));
		await screen.findByText("Couldn't update this bot's pin. Try again.");
		expect(pinned.getByRole("link", { name: linear.name })).toBeTruthy();
	});

	it("lists personal bots in saved pin order and excludes other members' assistants", async () => {
		const newer = {
			...personalAssistant,
			id: "0199a3a0-0000-7000-8000-0000000000c1",
			defaultProjectId: "0199a3a0-0000-7000-8000-0000000002c1",
			name: "Personal Assistant 2",
			handle: "personal-assistant-2",
			createdAt: "2026-10-01T00:00:00.000Z",
		};
		const someoneElses = {
			...personalAssistant,
			id: "0199a3a0-0000-7000-8000-0000000000c2",
			defaultProjectId: "0199a3a0-0000-7000-8000-0000000002c2",
			name: "Ada's assistant",
			permissions: { ...personalAssistant.permissions, talk: false },
		};
		client.api.bots.list.mockReturnValue(
			Effect.succeed([
				{ ...newer, pinned: true, pinPosition: 1 },
				someoneElses,
				{ ...personalAssistant, pinned: true, pinPosition: 0 },
			]),
		);
		mount("/suga/projects");

		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		await within(sidebar).findByRole("link", { name: newer.name });
		const pinned = within(sidebar).getByRole("group", { name: "Pinned" });
		expect(
			within(pinned)
				.getAllByRole("link")
				.map((link) => link.textContent),
		).toEqual([personalAssistant.name, newer.name]);
		expect(within(sidebar).queryByRole("link", { name: someoneElses.name })).toBeNull();
	});

	it("says what waits in the Personal Assistant's row, as a bot's row does", async () => {
		client.api.bots.list.mockReturnValue(Effect.succeed([linear, personalAssistant]));
		client.api.chats.attentionMarks.mockReturnValue(
			Effect.succeed({
				projects: {
					[personalAssistant.defaultProjectId]: {
						unreadMessages: 2,
						needsApproval: true,
						failedAutomations: 0,
					},
				},
			}),
		);
		mount("/suga/projects");

		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		await within(sidebar).findByRole("link", {
			// A browser reads the space after the comma, which jsdom drops.
			name: /^Personal Assistant,\s?2 unread messages, needs you$/,
		});
	});

	it("lands on Home on a phone, showing what waits in the Personal Assistant's row", async () => {
		client.api.bots.list.mockReturnValue(Effect.succeed([linear, personalAssistant]));
		client.api.chats.attentionMarks.mockReturnValue(
			Effect.succeed({
				projects: {
					[personalAssistant.defaultProjectId]: {
						unreadMessages: 2,
						needsApproval: true,
						failedAutomations: 0,
					},
				},
			}),
		);
		mount("/");

		const home = await screen.findByRole("region", { name: "Home" });
		await within(home).findByRole("link", {
			name: /^Personal Assistant,\s?2 unread messages, needs you$/,
		});
	});

	it("gives an open bot a sidebar of its own, listing its chats", async () => {
		onWideScreen();
		mount(linearPage);

		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		await within(sidebar).findByRole("navigation", { name: `${linear.name}'s pages` });
		const work = await within(sidebar).findByRole("region", { name: "Chats" });
		await within(work).findByRole("link", { name: new RegExp(chatWith(linear).title) });
		expect(within(sidebar).getByRole("group", { name: "Projects" })).toBeTruthy();
	});

	it("lists Automations among a Personal Assistant's pages, as for any bot", async () => {
		onWideScreen();
		mount(`/suga/bots/${personalAssistant.handle}`);

		const pages = await screen.findByRole("navigation", {
			name: `${personalAssistant.name}'s pages`,
		});
		await within(pages).findByRole("link", { name: /Automations/ });
	});

	it("opens the project directory from Search beside a bot", async () => {
		onWideScreen();
		const { router } = mount(linearPage);
		const workspace = within(await screen.findByRole("navigation", { name: "Projects and bots" }));
		fireEvent.click(await workspace.findByRole("button", { name: "Search" }));
		const search = within(await screen.findByRole("dialog", { name: "Search" }));
		await search.findByRole("option", { name: "Bots" });
		fireEvent.click(search.getByRole("option", { name: "Projects" }));
		await waitFor(() => expect(router.state.location.pathname).toBe("/suga/projects"));
		await screen.findByRole("group", { name: "Bots" });
	});

	it("opens the workspace's own page on a new chat with your first pinned bot, making none", async () => {
		onWideScreen();
		client.api.bots.list.mockReturnValue(
			Effect.succeed(bots.map((bot, index) => ({ ...bot, pinPosition: bots.length - index }))),
		);
		mount("/suga");

		await screen.findByLabelText(`Message ${bots.at(-1)?.name}`);
		expect(client.api.bots.create).not.toHaveBeenCalled();
	});

	it("offers to try again on the workspace's own page when your bots could not be read", async () => {
		client.api.bots.list.mockReturnValue(
			Effect.fail(new InternalServerError({ message: userText`Nope` })),
		);
		mount("/suga");

		await screen.findByText("Couldn't load your workspace");
		expect(screen.queryByRole("navigation", { name: "Sidebar" })).toBeNull();
		client.api.bots.list.mockReturnValue(Effect.succeed(bots));
		fireEvent.click(screen.getByRole("button", { name: "Try again" }));
		await screen.findByLabelText(`Message ${bots[0]?.name}`);
	});

	it("keeps projects available while the second column switches to approvals", async () => {
		onWideScreen();
		const { router } = mount("/suga/projects/sales");

		const rail = await screen.findByRole("navigation", { name: "Projects and bots" });
		expect(
			(await within(rail).findByRole("link", { name: "Sales" })).getAttribute("aria-current"),
		).toBe("page");
		await screen.findByRole("navigation", { name: "Sales's pages" });
		const navigation = within(screen.getByRole("navigation", { name: "Sidebar" }));
		fireEvent.click(navigation.getByRole("link", { name: "Approvals" }));

		await waitFor(() => expect(router.state.location.pathname).toBe("/suga/approvals"));
		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		await within(sidebar).findByRole("link", { name: "Sales" });
		expect(
			within(sidebar).getByRole("link", { name: "Approvals" }).getAttribute("aria-current"),
		).toBe("page");
		expect(screen.getByRole("navigation", { name: "Projects and bots" })).toBe(rail);
		expect(screen.queryByRole("navigation", { name: "Sales's pages" })).toBeNull();
	});

	it("keeps the open page when switching owners if the member may open it", async () => {
		onWideScreen();
		client.api.computerProviders.access.mockReturnValue(Effect.succeed({ enabled: true }));
		client.api.projectComputer.get.mockReturnValue(Effect.never);
		const changed = new Map([
			[
				triager.id,
				{
					...triager,
					permissions: {
						...triager.permissions,
						resources: { ...triager.permissions.resources, openSettings: false },
					},
				},
			],
			[linear.id, { ...linear, usesComputer: true }],
		]);
		client.api.bots.list.mockReturnValue(
			Effect.succeed([...bots.map((bot) => changed.get(bot.id) ?? bot), personalAssistant]),
		);
		const { router } = mount("/suga/projects/sales/settings/members");
		const opens = (name: string) =>
			within(screen.getByRole("navigation", { name: "Projects and bots" }))
				.getByRole("link", { name })
				.getAttribute("href");

		const rail = await screen.findByRole("navigation", { name: "Projects and bots" });
		await within(rail).findByRole("link", { name: triager.name });
		expect(opens("Sales")).toBe("/suga/projects/sales/settings");
		expect(opens("Suga-Team")).toBe("/suga/projects/suga-team/settings");
		expect(opens(linear.name)).toBe(`${linearPage}/settings`);
		expect(opens(triager.name)).toBe(`/suga/bots/${triager.handle}`);

		await router.navigate({
			to: "/$workspace/projects/$project/computer",
			params: { workspace: "suga", project: "sales" },
		});
		await waitFor(() => expect(opens("Suga-Team")).toBe("/suga/projects/suga-team/computer"));
		expect(opens(linear.name)).toBe(`${linearPage}/computer`);
		expect(opens(personalAssistant.name)).toBe(`/suga/bots/${personalAssistant.handle}/computer`);

		await router.navigate({ to: `${linearPage}/new` });
		await waitFor(() => expect(opens("Sales")).toBe("/suga/projects/sales/new"));

		await router.navigate({ to: `${linearPage}/chats/${chatWith(linear).id}` });
		await waitFor(() => expect(opens("Sales")).toBe("/suga/projects/sales"));
	});

	it("collapses both columns together without changing the page or the selected bot", async () => {
		onWideScreen();
		const { router } = mount(`${linearPage}/settings`);
		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		const main = await screen.findByRole("main");
		const toggle = await within(main).findByRole("button", { name: "Toggle Sidebar" });
		fireEvent.click(toggle);
		await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
		expect(sidebar.closest("[inert]")).toBeTruthy();
		fireEvent.click(toggle);
		await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
		expect(sidebar.closest("[inert]")).toBeNull();
		expect(router.state.location.pathname).toBe(`${linearPage}/settings`);
		const bot = within(sidebar).getByRole("link", { name: linear.name });
		expect(bot.getAttribute("aria-current")).toBe("page");
	});

	it("makes a new bot from the + beside Bots", async () => {
		mount("/suga/projects");

		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		fireEvent.click(await within(sidebar).findByRole("button", { name: "New bot" }));
		await screen.findByRole("dialog", { name: "New bot" });
	});

	it("opens your preferences from your menu", async () => {
		mount(linearPage);

		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		fireEvent.click(await within(sidebar).findByRole("button", { name: /^Account:/ }));
		expect(
			(await screen.findByRole("menuitem", { name: "Preferences" })).getAttribute("href"),
		).toBe(`${linearPage}?settings=account`);
	});
});

describe("a public project you're not in", () => {
	const notIn = () =>
		client.api.projects.list.mockReturnValue(
			Effect.succeed(
				projects.map((project) =>
					project.slug === "sales"
						? {
								...project,
								isMember: false,
								permissions: { ...project.permissions, join: true, leave: false },
							}
						: project,
				),
			),
		);

	it("asks a workspace Admin outside the project to join when they follow a chat link", async () => {
		notIn();
		client.api.projects.join.mockReturnValue(Effect.succeed(projects[1]));
		mount("/suga/projects/sales/0199a3a0-0000-7000-8000-0000000003e1");

		const join = await screen.findByRole("button", { name: "Join Sales" });
		expect(screen.queryByRole("button", { name: "Resolve" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Delete chat" })).toBeNull();
		fireEvent.click(join);

		await waitFor(() =>
			expect(client.api.projects.join).toHaveBeenCalledWith({
				params: { projectId: projects[1]?.id },
			}),
		);
		expect(client.api.chats.projectChats).not.toHaveBeenCalledWith({
			params: { projectId: projects[1]?.id },
		});
	});

	it("joins it from the directory by its name, and says why when joining fails", async () => {
		notIn();
		client.api.projects.join.mockReturnValue(
			Effect.fail(new InternalServerError({ message: userText`Could not join` })),
		);
		mount("/suga/projects");

		const group = await screen.findByRole("list", { name: "To join" });
		fireEvent.click(within(group).getByRole("button", { name: "Join Sales" }));

		await screen.findByText("Could not join");
	});

	it("keeps its settings closed, offering Join in their place", async () => {
		notIn();
		mount("/suga/projects/sales/settings");

		await screen.findByRole("button", { name: "Join Sales" });
		expect(screen.queryByRole("button", { name: "Delete project" })).toBeNull();
	});
});

describe("a project's chats", () => {
	const sales = projects[1] as (typeof projects)[number];
	const chatIn = (id: string, title: string) =>
		listedChat({
			kind: "project_chat",
			id,
			workspaceId: workspace.id,
			projectId: sales.id,
			botId: null,
			title,
			resolvedAt: null,
			createdAt: "2026-09-18T06:00:00.000Z",
			updatedAt: "2026-09-18T06:00:00.000Z",
		});

	it("opens a project that has chats at a new one, as a bot's page does", async () => {
		onWideScreen();
		client.api.chats.projectChats.mockReturnValue(
			Effect.succeed({
				runs: [],
				chats: [
					chatIn("0199a3a0-0000-7000-8000-0000000000f1", "Launch"),
					chatIn("0199a3a0-0000-7000-8000-0000000000f2", "Pricing"),
				],
				automations: [],
			}),
		);
		const { router } = mount(`/suga/projects/${sales.slug}`);

		await screen.findByText(`Start a chat in ${sales.name}`);
		await screen.findByRole("group", {
			name: `${sam.name}. ${research.name}, ${triager.name} and ${linear.name}`,
		});
		await screen.findByText("Launch");
		expect(router.state.location.pathname).toBe(`/suga/projects/${sales.slug}`);
	});

	it("waits for runs before saying the project's work is empty", async () => {
		onWideScreen();
		const runs = pendingAnswer();
		client.api.automations.projectRuns.mockReturnValue(runs.effect);
		mount(`/suga/projects/${sales.slug}`);
		await screen.findByLabelText(`Message ${sales.name}`);
		expect(screen.queryByText("No chats yet")).toBeNull();
		runs.answer(Effect.succeed({ items: [], nextCursor: null }));
		await screen.findByText("No chats yet");
	});

	it("offers to retry unavailable runs instead of saying the project is empty", async () => {
		onWideScreen();
		client.api.automations.projectRuns.mockReturnValue(
			Effect.fail(new BadRequest({ message: userText`Runs unavailable` })),
		);
		mount(`/suga/projects/${sales.slug}`);
		const retry = await screen.findByRole("button", { name: "Retry automation runs" });
		expect(screen.queryByText("No chats yet")).toBeNull();
		client.api.automations.projectRuns.mockReturnValue(
			Effect.succeed({ items: [], nextCursor: null }),
		);
		fireEvent.click(retry);
		await screen.findByText("No chats yet");
	});

	it("refreshes the sidebar immediately and once more for the rest of a burst", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		const { queries } = mount(`/suga/projects/${sales.slug}`);
		await screen.findByText("No chats yet");
		await waitFor(() => expect(queries.isFetching()).toBe(0));

		const { projectChats, attentionMarks, attention } = client.api.chats;
		const reads = [projectChats, attentionMarks, attention];
		for (const read of reads) read.mockClear();
		const first = pendingAnswer();
		projectChats.mockReturnValueOnce(first.effect);
		const latest = chatIn("0199a3a0-0000-7000-8000-0000000000f1", "Launch");
		const changed = streamEvent("chat.changed", { chatId: latest.chat.id });
		await act(async () => updates.emit(changed));
		expect(projectChats).toHaveBeenCalledTimes(1);

		projectChats.mockReturnValue(Effect.succeed({ chats: [latest], runs: [], automations: [] }));
		attentionMarks.mockReturnValue(
			Effect.succeed({
				projects: { [sales.id]: { unreadMessages: 2, needsApproval: true, failedAutomations: 0 } },
			}),
		);
		attention.mockReturnValue(Effect.succeed({ waitingApprovals: 1, unreadForYou: 2 }));
		await act(async () => {
			for (let i = 0; i < 7; i++) updates.emit(changed);
		});
		for (const read of reads) expect(read).toHaveBeenCalledTimes(1);

		first.answer(Effect.succeed({ chats: [], runs: [], automations: [] }));
		await screen.findByText("Launch");
		await screen.findByRole("link", { name: "Sales, 2 unread messages, needs you" });
		await screen.findByRole("link", { name: /^Approvals\s?1 waiting on you$/ });
		expect(document.title).toMatch(/^\(3\)/);
		for (const read of reads) expect(read).toHaveBeenCalledTimes(2);
	});

	it("lists a scheduled run that started and finished while the project was open", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		const firstRuns = pendingAnswer();
		client.api.automations.projectRuns.mockReturnValue(firstRuns.effect);
		client.api.chats.projectChats.mockReturnValue(
			Effect.succeed({
				runs: [],
				chats: [chatIn("0199a3a0-0000-7000-8000-0000000000f1", "Launch")],
				automations: [],
			}),
		);
		mount(`/suga/projects/${sales.slug}`);
		await screen.findByText("Launch");

		const at = "2026-09-18T09:00:00.000Z";
		const run: ListedRun = {
			id: "0199a3a0-0000-7000-8000-0000000003e5",
			automationId: "0199a3a0-0000-7000-8000-0000000003e1",
			workspaceId: workspace.id,
			botId: "0199a3a0-0000-7000-8000-0000000000b1",
			chatId: "0199a3a0-0000-7000-8000-0000000003e6",
			rootChatId: "0199a3a0-0000-7000-8000-0000000003e7",
			automationName: "Morning pipeline review",
			instructions: "Review the pipeline.",
			trigger: { kind: "routine", scheduledAt: at, acceptedAt: at },
			state: "completed",
			error: null,
			posted: true,
			acceptedAt: at,
			startedAt: at,
			finishedAt: at,
			resolvedAt: null,
			lastMovedAt: at,
		};
		serveProjectRuns([run]);
		updates.emit(
			streamEvent("chat.nested_chat_changed", {
				rootChatId: run.rootChatId,
				chatId: run.chatId,
			}),
		);

		fireEvent.click(await screen.findByRole("button", { name: /^Automation runs/ }));
		await screen.findByText(run.automationName);
		firstRuns.answer(Effect.succeed({ items: [], nextCursor: null }));

		const olderRun = {
			...run,
			id: "0199a3a0-0000-7000-8000-0000000003e8",
			chatId: "0199a3a0-0000-7000-8000-0000000003e9",
			automationName: "Earlier pipeline review",
			acceptedAt: "2026-09-17T09:00:00.000Z",
		};
		serveProjectRuns([olderRun, run]);
		updates.emit(streamEvent("chat.changed", { chatId: olderRun.chatId, runProjectId: sales.id }));

		await screen.findByRole("link", { name: /Earlier pipeline review/ });
	});

	it("marks a run whose chat waits on the viewer, as the project's mark counts it", async () => {
		onWideScreen();
		const at = "2026-09-18T09:00:00.000Z";
		const run: ListedRun = {
			id: "0199a3a0-0000-7000-8000-0000000003e5",
			automationId: "0199a3a0-0000-7000-8000-0000000003e1",
			workspaceId: workspace.id,
			botId: "0199a3a0-0000-7000-8000-0000000000b1",
			chatId: "0199a3a0-0000-7000-8000-0000000003e6",
			rootChatId: "0199a3a0-0000-7000-8000-0000000003e7",
			automationName: "Morning pipeline review",
			instructions: "Review the pipeline.",
			trigger: { kind: "routine", scheduledAt: at, acceptedAt: at },
			state: "completed",
			error: null,
			posted: true,
			acceptedAt: at,
			startedAt: at,
			finishedAt: at,
			resolvedAt: null,
			lastMovedAt: at,
		};
		serveProjectRuns([run]);
		client.api.chats.projectChats.mockReturnValue(
			Effect.succeed({
				chats: [],
				automations: [],
				runs: [{ chatId: run.chatId, unreadMessages: 1, needsApproval: false, mentionsYou: true }],
			}),
		);
		mount(`/suga/projects/${sales.slug}`);

		const row = (await screen.findByText(run.automationName)).closest("a");
		if (!row) throw new Error("The run is listed without its link");
		expect(within(row).getByText("Needs you")).toBeTruthy();
		expect(row.textContent).toContain("to reply");
	});

	it("starts the first chat of a project with none from its first message, as a bot's page does", async () => {
		onWideScreen();
		const started = chatIn("0199a3a0-0000-7000-8000-0000000000f3", "Plan the kickoff");
		client.api.chats.startProjectChat.mockImplementation(() =>
			Effect.succeed({
				chat: started.chat,
				message: { id: "0199a3a0-0000-7000-8000-0000000000f4", chatId: started.chat.id },
			}),
		);
		const { router } = mount(`/suga/projects/${sales.slug}`);

		await screen.findByText(`Start a chat in ${sales.name}`);
		const composer = await screen.findByLabelText(`Message ${sales.name}`);
		composer.textContent = "Plan the kickoff";
		fireEvent.input(composer);
		fireEvent.click(screen.getByRole("button", { name: "Start chat" }));

		await waitFor(() =>
			expect(client.api.chats.startProjectChat).toHaveBeenCalledWith({
				params: { projectId: sales.id },
				payload: {
					retryKey: expect.any(String),
					timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
					message: "Plan the kickoff",
				},
			}),
		);
		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				`/suga/projects/${sales.slug}/${started.chat.id}`,
			),
		);
	});

	it("starts a chat again with the same message when its first answer was lost, so it starts once", async () => {
		onWideScreen();
		const started = chatIn("0199a3a0-0000-7000-8000-0000000000f3", "Plan the kickoff");
		client.api.chats.startProjectChat
			.mockReturnValueOnce(Effect.fail(new InternalServerError({ message: userText`Lost` })))
			.mockImplementation(() =>
				Effect.succeed({
					chat: started.chat,
					message: { id: "0199a3a0-0000-7000-8000-0000000000f4", chatId: started.chat.id },
				}),
			);
		mount(`/suga/projects/${sales.slug}`);
		const composer = await screen.findByLabelText(`Message ${sales.name}`);
		composer.textContent = "Plan the kickoff";
		fireEvent.input(composer);
		fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
		await waitFor(() => expect(client.api.chats.startProjectChat).toHaveBeenCalledTimes(1));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: "Start chat" }).hasAttribute("disabled")).toBe(
				false,
			),
		);

		fireEvent.click(screen.getByRole("button", { name: "Start chat" }));

		await waitFor(() => expect(client.api.chats.startProjectChat).toHaveBeenCalledTimes(2));
		const [first, second] = client.api.chats.startProjectChat.mock.calls.map(
			([request]) => (request as { payload: { retryKey: string } }).payload.retryKey,
		);
		expect(second).toBe(first);
	});
});

describe("a project's settings on a phone", () => {
	it("goes back from its Members and its Bots to its Settings, which they sit under", async () => {
		for (const page of ["members", "bots"]) {
			mount(`/suga/projects/sales/settings/${page}`);

			const back = await screen.findByRole("link", { name: "Back to Settings" });
			expect(back.getAttribute("href")).toBe("/suga/projects/sales/settings");
			cleanup();
		}
	});

	it("goes back from its Settings to the project", async () => {
		mount("/suga/projects/sales/settings");

		const back = await screen.findByRole("link", { name: "Back to Sales" });
		expect(back.getAttribute("href")).toBe("/suga/projects/sales");
	});
});

describe("a bot on a phone", () => {
	it("opens to its chats and its pages, with + to start a chat", async () => {
		const { router } = mount(linearPage);

		const page = await screen.findByRole("region", { name: linear.name });
		await within(page).findByRole("link", { name: new RegExp(chatWith(linear).title) });
		within(page).getByRole("link", { name: "Files" });
		fireEvent.click(within(page).getByRole("link", { name: `New chat with ${linear.name}` }));

		await waitFor(() => expect(router.state.location.pathname).toBe(`${linearPage}/new`));
		await screen.findByLabelText(`Message ${linear.name}`);
	});

	it("goes back from a new chat opened first to the bot's chats, not to itself", async () => {
		const { router } = mount(`${linearPage}/new`);

		const back = await screen.findByRole("link", { name: `Back to ${linear.name}` });
		expect(back.getAttribute("href")).toBe(linearPage);
		fireEvent.click(back);

		await waitFor(() => expect(router.state.location.pathname).toBe(linearPage));
		await screen.findByRole("region", { name: linear.name });
	});

	it("offers an administrator a model for a personal bot without one while none is offered, not its settings", async () => {
		client.api.modelProviders.listEnabledModels.mockReturnValue(
			Effect.succeed({ models: [], defaultModel: null }),
		);
		client.api.bots.list.mockReturnValue(
			Effect.succeed([{ ...personalAssistant, assistant: false, model: null }]),
		);
		mount(`/suga/bots/${personalAssistant.handle}/new`);

		const link = await screen.findByRole("link", { name: "Turn on a model" });
		expect(link.getAttribute("href")).toBe(
			`/suga/bots/${personalAssistant.handle}/new?settings=providers`,
		);
		expect(screen.queryByRole("link", { name: "Choose a model" })).toBeNull();
	});

	it("tells an editor who cannot switch a model on who can, for their personal bot", async () => {
		apiAnswers({ role: "editor" });
		client.api.modelProviders.listEnabledModels.mockReturnValue(
			Effect.succeed({ models: [], defaultModel: null }),
		);
		client.api.bots.list.mockReturnValue(
			Effect.succeed([{ ...personalAssistant, assistant: false, model: null }]),
		);
		mount(`/suga/bots/${personalAssistant.handle}/new`);

		await screen.findByText(
			`Ask a workspace Admin to turn on a model for ${personalAssistant.name}.`,
		);
		expect(screen.queryByRole("link", { name: "Choose a model" })).toBeNull();
	});

	it("sends an editor to the model picker for their personal bot when the workspace offers models", async () => {
		apiAnswers({ role: "editor" });
		client.api.bots.list.mockReturnValue(
			Effect.succeed([{ ...personalAssistant, assistant: false, model: null }]),
		);
		const { router } = mount(`/suga/bots/${personalAssistant.handle}/new`);

		fireEvent.click(await screen.findByRole("link", { name: "Choose a model" }));

		await waitFor(() =>
			expect(router.state.location.pathname).toBe(
				`/suga/bots/${personalAssistant.handle}/settings`,
			),
		);
		await screen.findByRole("button", { name: "Model: None chosen" });
	});
});

describe("starting a chat with a bot", () => {
	it("stays on the bot opened while the chat started, rather than going to the chat", async () => {
		onWideScreen();
		const starting = pendingAnswer();
		client.api.chats.startProjectChat.mockReturnValue(starting.effect);
		const { router } = mount(linearPage);
		const composer = await screen.findByLabelText(`Message ${linear.name}`);
		writeDraft(composer, "Plan the kickoff");
		fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
		await waitFor(() => expect(client.api.chats.startProjectChat).toHaveBeenCalled());

		const triagerPage = `/suga/bots/${triager.handle}`;
		await router.navigate({ to: triagerPage });
		const started = listedChat(chatWith(linear));
		const chatsAsked = client.api.chats.projectChats.mock.calls.length;
		starting.answer(
			Effect.succeed({
				chat: started.chat,
				message: {
					id: "0199a3a0-0000-7000-8000-0000000000fb",
					chatId: started.chat.id,
				},
			}),
		);

		// The chat list is asked for again once the chat has started, wherever the member is.
		await waitFor(() =>
			expect(client.api.chats.projectChats.mock.calls.length).toBeGreaterThan(chatsAsked),
		);
		expect(router.state.location.pathname).toBe(triagerPage);
	});
});

describe("the settings navigation", () => {
	it("lists your settings first, then the workspace's sections, and no bots or projects", async () => {
		onWideScreen();
		const { router } = mount("/suga/settings");

		const rail = await screen.findByRole("navigation", { name: "Settings" });
		const groups = within(rail).getAllByRole("group");
		expect(groups[0]?.getAttribute("aria-labelledby")).toBeTruthy();
		const you = within(rail).getByRole("group", { name: "You" });
		const workspace = within(rail).getByRole("group", { name: "Workspace" });
		expect(groups[0]).toBe(you);

		await within(workspace).findByRole("link", { name: "Models" });
		within(workspace).getByRole("link", { name: "Computers" });
		expect(
			within(workspace).getByRole("link", { name: "General" }).getAttribute("aria-current"),
		).toBe("page");
		expect(within(rail).queryByRole("group", { name: "Projects" })).toBeNull();
		expect(within(rail).queryByRole("group", { name: "Bots" })).toBeNull();

		fireEvent.click(within(you).getByRole("link", { name: "General" }));

		await waitFor(() => expect(settingsOpenIn(router)).toBe("account"));
	});

	it("leaves the roster uncounted while you are the only member in it", async () => {
		onWideScreen();
		client.api.workspaces.memberships.mockReturnValue(
			Effect.succeed([
				{
					id: "0199a3a0-0000-7000-8000-0000000000d1",
					role: "admin",
					member: sam,
					joinedAt: "2026-09-09T00:00:00.000Z",
				},
			]),
		);
		mount("/suga/settings");

		// General counts the members too, so once it does the roster has answered.
		await screen.findByText("Workspace with 1 member and 2 projects");
		const rail = await screen.findByRole("navigation", { name: "Settings" });

		// The one member is you. "1" tells nobody anything they did not know.
		within(rail).getByRole("link", { name: "Members" });
	});

	it.each([
		"/suga/settings",
		"/suga/settings/providers/system",
		"/suga?settings=members/0199a3a0-0000-7000-8000-0000000000d2",
		"/suga?settings=personal-bots",
		"/suga?settings=access/project/0199a3a0-0000-7000-8000-0000000000a1",
	])("keeps %s personal for a Member", async (path) => {
		onWideScreen();
		apiAnswers({ role: "editor" });
		mount(path);
		await screen.findByRole("heading", { name: "Your settings" });
		const nav = screen.getByRole("navigation", { name: "Settings" });
		within(nav).getByRole("link", { name: "Notifications" });
		expect(within(nav).queryByRole("group", { name: "Workspace" })).toBeNull();
		expect(client.api.workspaces.listAccess).not.toHaveBeenCalled();
		expect(client.api.bots.listForRestriction).not.toHaveBeenCalled();
		expect(client.api.workspaces.invitations).not.toHaveBeenCalled();
	});

	it("leaves setup when an Admin becomes a Member", async () => {
		onWideScreen();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		client.api.bots.list.mockReturnValue(Effect.succeed([{ ...personalAssistant, model: null }]));
		mount("/workspace-setup?workspace=suga");
		await screen.findByRole("heading", { name: "Connect a provider" });
		apiAnswers({ role: "editor" });
		updates.emit(streamEvent("reach.changed", { about: { kind: "membership", memberId: sam.id } }));
		await screen.findByRole("navigation", { name: "Sidebar" });
	});

	it("closes the roster when an Admin becomes a Member", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		mount("/suga/you?settings=members");
		await screen.findByText("dana@example.com");
		apiAnswers({ role: "editor" });
		updates.emit(streamEvent("reach.changed", { about: { kind: "membership", memberId: sam.id } }));
		await screen.findByRole("heading", { name: "Your settings" });
		expect(screen.queryByText("dana@example.com")).toBeNull();
		fireEvent.click(screen.getByRole("link", { name: "Back" }));
		await screen.findByRole("link", { name: /Account and notifications/ });
		expect(screen.queryByRole("heading", { name: "Workspace" })).toBeNull();
	});
});

/**
 * Answers making the workspace's first bot, `name`, with it, and lists it
 * with the Personal Assistant from then on.
 */
function firstBotMade(name: string) {
	const made = {
		...linear,
		id: "0199a3a0-0000-7000-8000-0000000000c8",
		name,
		visibility: "draft" as const,
		handle: name.toLowerCase(),
		address: name.toLowerCase(),
	};
	client.api.bots.create.mockImplementation(() => {
		client.api.bots.list.mockReturnValue(Effect.succeed([personalAssistant, made]));
		return Effect.succeed(made);
	});
	return made;
}

describe("routes", () => {
	it("lands on a new chat at the workspace's own address, with no bot in the sidebar marked open", async () => {
		onWideScreen();
		const { router } = mount("/");

		await waitFor(() => expect(router.state.location.pathname).toBe("/suga"));
		await screen.findByRole("combobox", { name: /^Bot: / });
		expect(screen.getByRole("heading", { level: 1, name: "New chat" })).toBeTruthy();
		const sidebar = screen.getByRole("navigation", { name: "Sidebar" });
		const assistant = await within(sidebar).findByRole("link", {
			name: new RegExp(`^${personalAssistant.name}`),
		});
		expect(assistant.getAttribute("aria-current")).toBeNull();
	});

	it("keeps the picker available while opening a bot for the first time", async () => {
		onWideScreen();
		client.api.bots.list.mockReturnValue(Effect.succeed([{ ...triager, defaultProjectId: null }]));
		const opening = pendingAnswer();
		client.api.bots.open.mockReturnValue(opening.effect);
		mount("/suga");
		await screen.findByRole("combobox", { name: `Bot: ${triager.name}` });
		expect(screen.queryByLabelText(`Message ${triager.name}`)).toBeNull();
		opening.answer(Effect.succeed({ projectId: triager.defaultProjectId }));
		await screen.findByLabelText(`Message ${triager.name}`);
	});

	it("keeps the new chat with the bot it opened on once that bot is unpinned", async () => {
		onWideScreen();
		client.api.bots.list.mockReturnValue(Effect.succeed([triager, linear]));
		const { queries } = mount("/suga");
		const picker = await screen.findByRole("combobox", { name: `Bot: ${triager.name}` });

		client.api.bots.list.mockReturnValue(Effect.succeed([{ ...triager, pinned: false }, linear]));
		await queries.invalidateQueries();
		const sidebar = screen.getByRole("navigation", { name: "Sidebar" });
		const others = within(sidebar).getByRole("group", { name: "Bots" });
		await within(others).findByRole("link", { name: triager.name });

		expect(picker.getAttribute("aria-label")).toBe(`Bot: ${triager.name}`);
	});

	it("holds the new chat's draft for another bot once the bot it was for is deleted", async () => {
		onWideScreen();
		const namesake = { ...linear, name: triager.name };
		client.api.bots.list.mockReturnValue(Effect.succeed([triager, namesake]));
		const { queries } = mount("/suga");
		await screen.findByRole("combobox", { name: `Bot: ${triager.name}` });
		const composer = await screen.findByLabelText(`Message ${triager.name}`);
		composer.textContent = "Plan the kickoff";
		fireEvent.input(composer);
		const startChat = screen.getByRole("button", { name: "Start chat" });
		await waitFor(() => expect(startChat.hasAttribute("disabled")).toBe(false));

		client.api.bots.list.mockReturnValue(Effect.succeed([namesake]));
		await queries.invalidateQueries();
		const picker = await screen.findByRole("combobox", { name: "Choose a bot" });
		expect(startChat.hasAttribute("disabled")).toBe(true);

		fireEvent.click(picker);
		fireEvent.click(await screen.findByRole("option", { name: new RegExp(`^${namesake.name}`) }));
		await waitFor(() => expect(picker.getAttribute("aria-label")).toBe(`Bot: ${namesake.name}`));
		expect(startChat.hasAttribute("disabled")).toBe(false);
		expect(composer.textContent).toBe("Plan the kickoff");
	});

	it("opens each workspace's new chat with that workspace's bot, coming back to one too", async () => {
		onWideScreen();
		const nitric = { ...workspace, id: "0199a3a0-0000-7000-8000-0000000000f9", slug: "nitric" };
		const scout = { ...linear, id: "0199a3a0-0000-7000-8000-0000000000fa", name: "Scout" };
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, nitric]));
		client.api.bots.list.mockImplementation(({ params }) =>
			Effect.succeed(params.workspace === nitric.id ? [scout] : [triager, linear]),
		);
		const { router } = mount("/suga");
		await screen.findByRole("combobox", { name: `Bot: ${triager.name}` });

		await router.navigate({ to: "/$workspace", params: { workspace: nitric.slug } });
		await screen.findByRole("combobox", { name: `Bot: ${scout.name}` });
		await router.navigate({ to: "/$workspace", params: { workspace: workspace.slug } });

		await screen.findByRole("combobox", { name: `Bot: ${triager.name}` });
	});

	it("sends somebody signed out to the sign-in page, remembering where they were going", async () => {
		const destination = `${linearPage}?message=0199a3a0-0000-7000-8000-0000000000aa`;
		const { router } = mount(destination, { member: null });

		await screen.findByRole("heading", { name: "Sign in to Sugabots" });
		expect(document.title).toBe("Sign in - Sugabots");
		await screen.findByRole("button", { name: "Sign in" });
		await waitFor(() => {
			expect(router.state.location.pathname).toBe("/sign-in");
		});
		expect(router.state.location.search).toEqual({ returnTo: destination });
	});

	it("returns a signed-in visit to the sign-in page to where it was going, search and all", async () => {
		onWideScreen();
		const destination = `/suga/bots/${linear.handle}/settings?tab=automations`;
		const { router } = mount(`/sign-in?returnTo=${encodeURIComponent(destination)}`);

		const pages = await screen.findByRole("navigation", { name: `${linear.name}'s pages` });
		await within(pages).findByRole("link", { name: /^Automations/ });
		expect(router.state.location.href).toBe(destination);
	});

	it("will not return from the sign-in page to another site", async () => {
		const { router } = mount(`/sign-in?returnTo=${encodeURIComponent("//evil.example/steal")}`);

		await waitFor(() => expect(router.state.location.pathname).toBe("/suga/home"));
	});

	it("walks a new workspace from its first bot to its chat", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(Effect.succeed([personalAssistant]));
		const made = firstBotMade("Chief");
		client.api.workspaceSetup.complete.mockReturnValue(Effect.void);
		const { router } = mount(`/workspace-setup?workspace=${workspace.slug}`);

		await screen.findByRole("heading", { name: "Make your first bot" });
		await waitFor(() => expect(router.state.location.pathname).toBe("/workspace-setup"));
		const create = screen.getByRole("button", { name: "Create bot" });
		expect(create.hasAttribute("disabled")).toBe(true);
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Chief" } });
		fireEvent.click(screen.getByRole("button", { name: "Customize appearance" }));
		fireEvent.click(screen.getByRole("radio", { name: "purple" }));
		fireEvent.click(screen.getByRole("radio", { name: /^Shared/ }));
		fireEvent.click(create);

		// The new Shared bot starts in a private setup chat.
		await waitFor(() =>
			expect(client.api.bots.create).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				payload: {
					name: "Chief",
					model: personalAssistant.model,
					color: "purple",
					shape: "circle",
					eyes: "pill",
					visibility: "public",
				},
			}),
		);
		expect(client.api.bots.update).not.toHaveBeenCalled();
		await screen.findByRole("heading", { name: "Invite members" });
		fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));

		await screen.findByRole("heading", { name: "Chief is ready" });
		fireEvent.click(screen.getByRole("button", { name: "Start talking" }));

		await waitFor(() =>
			expect(client.api.workspaceSetup.complete).toHaveBeenCalledWith({
				payload: { workspaceId: workspace.id, botId: made.id },
			}),
		);
		await waitFor(() =>
			expect(router.state.location.pathname.startsWith(`/suga/bots/${made.handle}`)).toBe(true),
		);
	});

	it("keeps the unsaved first bot while the workspace is renamed", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(Effect.succeed([personalAssistant]));
		firstBotMade("Scout");
		const renamed = { ...workspace, name: "Suga Studio", slug: "suga-studio" };
		const saving = Promise.withResolvers<void>();
		client.api.workspaces.update.mockReturnValue(
			Effect.promise(async () => {
				await saving.promise;
				client.api.workspaces.list.mockReturnValue(Effect.succeed([renamed]));
				return renamed;
			}),
		);
		const { router } = mount(`/workspace-setup?workspace=${workspace.slug}`);

		fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Scout" } });
		fireEvent.click(screen.getByRole("radio", { name: /^Shared/ }));
		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		await screen.findByRole("heading", { name: "Connect a provider" });
		fireEvent.click(screen.getByRole("button", { name: "Back" }));
		fireEvent.change(await screen.findByLabelText("Workspace name"), {
			target: { value: renamed.name },
		});
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));
		// The address changes before the rename is saved, so until then it matches no workspace.
		await waitFor(() => expect(router.state.location.search).toEqual({ workspace: renamed.slug }));
		await act(async () => saving.resolve());

		fireEvent.click(await screen.findByRole("button", { name: /^OpenAI/ }));
		fireEvent.click(await screen.findByRole("button", { name: "gpt-5" }));
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));
		fireEvent.click(await screen.findByRole("button", { name: "Create bot" }));
		await waitFor(() =>
			expect(client.api.bots.create).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				payload: expect.objectContaining({ name: "Scout", visibility: "public" }),
			}),
		);
	});

	it("invites the addresses typed, and says how many it will send", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(Effect.succeed([personalAssistant]));
		firstBotMade("Chief");
		client.api.workspaces.invite.mockReturnValue(Effect.succeed({ id: "an-invitation" }));
		mount(`/workspace-setup?workspace=${workspace.slug}`);

		fireEvent.change(await screen.findByLabelText("Name"), { target: { value: "Chief" } });
		fireEvent.click(screen.getByRole("button", { name: "Create bot" }));
		const emails = await screen.findByLabelText("Email addresses");
		fireEvent.change(emails, { target: { value: "jay@nitric.io" } });
		fireEvent.click(screen.getByRole("button", { name: "Add" }));
		fireEvent.change(emails, { target: { value: "mara@nitric.io invalid" } });
		fireEvent.click(screen.getByRole("button", { name: /^Send/ }));
		expect(screen.getByRole("alert").textContent).toContain("invalid");
		expect(client.api.workspaces.invite).not.toHaveBeenCalled();
		fireEvent.change(emails, { target: { value: "JAY@nitric.io mara@nitric.io" } });
		fireEvent.click(screen.getByRole("button", { name: "Send 2 invitations" }));

		await waitFor(() => {
			for (const email of ["jay@nitric.io", "mara@nitric.io"]) {
				expect(client.api.workspaces.invite).toHaveBeenCalledWith(
					expect.objectContaining({ payload: expect.objectContaining({ email, role: "editor" }) }),
				);
			}
		});
		await screen.findByRole("heading", { name: "Chief is ready" });
		expect(client.api.workspaces.invite).toHaveBeenCalledTimes(2);
	});

	it("keeps only failed invitations when retrying workspace setup", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(
			Effect.succeed([personalAssistant, firstBotMade("Chief")]),
		);
		client.api.workspaces.invite
			.mockReturnValueOnce(Effect.fail(new InternalServerError({ message: userText`Try later` })))
			.mockReturnValue(Effect.succeed({ id: "an-invitation" }));
		mount(`/workspace-setup?workspace=${workspace.slug}`);

		fireEvent.change(await screen.findByLabelText("Email addresses"), {
			target: { value: "jay@nitric.io, mara@nitric.io" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Send 2 invitations" }));
		expect((await screen.findByRole("alert")).textContent).toContain("jay@nitric.io");
		expect(screen.queryByRole("button", { name: "Remove mara@nitric.io" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Send 1 invitation" }));
		await screen.findByRole("heading", { name: "Chief is ready" });
		expect(client.api.workspaces.invite).toHaveBeenCalledTimes(3);
		expect(client.api.workspaces.invite).toHaveBeenLastCalledWith(
			expect.objectContaining({ payload: expect.objectContaining({ email: "jay@nitric.io" }) }),
		);
	});

	it("starts at the model step while the first bot has no model, and will not skip it", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(
			Effect.succeed([{ ...personalAssistant, model: "switched-off" }]),
		);
		mount(`/workspace-setup?workspace=${workspace.slug}`);

		await screen.findByRole("heading", { name: "Connect a provider" });
		expect(screen.queryByRole("button", { name: "Skip for now" })).toBeNull();
	});

	it("adds the first provider from the Models picker, then switches on the model chosen for the first bot", async () => {
		client.api.projects.list.mockReturnValue(Effect.succeed([]));
		client.api.bots.list.mockReturnValue(Effect.succeed([personalAssistant]));
		client.api.modelProviders.listEnabledModels.mockReturnValue(
			Effect.succeed({ models: [], defaultModel: null }),
		);
		const openrouter = {
			...(modelProviders[0] as ModelProvider),
			id: "0199a3a0-0000-7000-8000-0000000000c9",
			builtIn: "openrouter" as const,
			name: "OpenRouter",
			models: ["meta/llama", "mistral/large"].map((modelId, index) => ({
				...(modelProviders[0]?.models[0] as ProviderModel),
				id: `0199a3a0-0000-7000-8000-0000000000e${index}`,
				enabled: false,
				modelId,
			})),
		};
		const [, large] = openrouter.models;
		let listed: ModelProvider[] = [];
		client.api.modelProviders.list.mockImplementation(() => Effect.sync(() => listed));
		client.api.modelProviders.create.mockReturnValue(
			Effect.sync(() => {
				listed = [openrouter];
				return openrouter;
			}),
		);
		// Adding it listed its models, so asking again and failing leaves enough to choose from.
		const { userMessage } = new DiscoveryUnavailable({ status: 503, statusText: "Busy" });
		client.api.modelProviders.discoverModels.mockReturnValue(
			Effect.fail(new BadRequest({ message: userMessage })),
		);
		client.api.modelProviders.updateModel.mockReturnValue(Effect.void);
		mount(`/workspace-setup?workspace=${workspace.slug}`);

		fireEvent.click(await screen.findByRole("button", { name: "Choose a provider" }));
		const picker = await screen.findByRole("dialog", { name: "Add provider" });
		fireEvent.click(within(picker).getByRole("button", { name: /^OpenRouter/ }));
		const step = await screen.findByRole("dialog", { name: "OpenRouter" });
		fireEvent.change(within(step).getByLabelText("API key"), { target: { value: "sk-or-test" } });
		fireEvent.click(within(step).getByRole("button", { name: "Add" }));

		await screen.findByRole("heading", { name: "Choose a model" });
		expect(client.api.modelProviders.create).toHaveBeenCalledWith({
			params: { workspace: workspace.id },
			payload: { provider: { builtIn: "openrouter", apiKey: "sk-or-test" } },
		});
		const next = screen.getByRole("button", { name: "Continue" });
		expect(next.hasAttribute("disabled")).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "mistral/large" }));
		fireEvent.click(next);

		// Switching the first model on runs the Personal Assistant on it; nothing changes the bot itself.
		await waitFor(() => expect(client.api.modelProviders.updateModel).toHaveBeenCalled());
		expect(client.api.bots.update).not.toHaveBeenCalled();
		expect(client.api.modelProviders.updateModel).toHaveBeenCalledWith({
			params: { workspace: workspace.id, providerId: openrouter.id, modelId: large?.id },
			payload: { changes: { enabled: true } },
		});
		await screen.findByRole("heading", { name: "Make your first bot" });
	});

	describe("when the first provider can't be reached", () => {
		const llama: ProviderModel = {
			...(modelProviders[0]?.models[0] as ProviderModel),
			id: "0199a3a0-0000-7000-8000-0000000000f1",
			modelId: "llama3.3",
			enabled: false,
		};
		const embedder: ProviderModel = {
			...llama,
			id: "0199a3a0-0000-7000-8000-0000000000f2",
			modelId: "nomic-embed-text",
			capabilities: ["embeddings"],
		};
		const wrongAddress = "http://localhost:9999/v1";
		const rightAddress = "http://localhost:11434/v1";
		/** What each address answers with: its models, or why not. One that isn't here can't be reached. */
		let servers: Record<string, ProviderModel[] | DomainError>;

		/** Adds Ollama at `wrongAddress`, and waits for setup to say what came of it. */
		async function addOllamaAtWrongAddress() {
			mount(`/workspace-setup?workspace=${workspace.slug}`);
			fireEvent.click(await screen.findByRole("button", { name: "Choose a provider" }));
			fireEvent.click(await screen.findByRole("button", { name: /^Ollama/ }));
			await enterAddress(wrongAddress);
			await screen.findByRole("heading", { name: "Can't reach Ollama" });
			expect(screen.getByRole("alert").textContent).toBe(
				"Check the server URL and make sure Ollama is running.",
			);
		}

		async function enterAddress(address: string) {
			const step = await screen.findByRole("dialog", { name: "Ollama" });
			fireEvent.change(within(step).getByLabelText("Server URL"), { target: { value: address } });
			fireEvent.click(within(step).getByRole("button", { name: "Add" }));
		}

		beforeEach(() => {
			servers = {};
			let ollama: ModelProvider = {
				...(modelProviders[0] as ModelProvider),
				id: "0199a3a0-0000-7000-8000-0000000000ca",
				builtIn: "ollama",
				name: "Ollama",
				baseUrl: rightAddress,
				active: false,
				status: "untested",
				hasApiKey: false,
				models: [],
			};
			client.api.projects.list.mockReturnValue(Effect.succeed([]));
			client.api.bots.list.mockReturnValue(Effect.succeed([personalAssistant]));
			client.api.modelProviders.listEnabledModels.mockReturnValue(
				Effect.succeed({ models: [], defaultModel: null }),
			);
			client.api.modelProviders.list.mockImplementation(() => Effect.sync(() => [ollama]));
			client.api.modelProviders.updateModel.mockReturnValue(Effect.void);
			// As the API does, a provider given a new address stays off until that address answers.
			client.api.modelProviders.update.mockImplementation(({ payload: { changes } }) =>
				Effect.sync(() => {
					const answers = changes.baseUrl === undefined || changes.baseUrl in servers;
					ollama = { ...ollama, ...changes, active: answers };
					return ollama;
				}),
			);
			client.api.modelProviders.discoverModels.mockImplementation(() =>
				Effect.suspend(() => {
					const answer = servers[ollama.baseUrl] ?? new DiscoveryUnreachable({ cause: "refused" });
					if (!Array.isArray(answer)) {
						return Effect.fail(
							new BadRequest({
								message: answer.userMessage,
								error: toPublicError<DomainError>(answer),
							}),
						);
					}
					ollama = { ...ollama, models: answer };
					return Effect.void;
				}),
			);
		});

		it("says why and lets the address be corrected", async () => {
			servers[rightAddress] = [llama];
			await addOllamaAtWrongAddress();

			fireEvent.click(screen.getByRole("button", { name: "Edit server URL" }));
			const step = await screen.findByRole("dialog", { name: "Ollama" });
			expect(within(step).getByLabelText<HTMLInputElement>("Server URL").value).toBe(wrongAddress);
			await enterAddress(rightAddress);

			await screen.findByRole("button", { name: llama.modelId });
			expect(screen.queryByRole("alert")).toBeNull();
		});

		it("keeps the reason the API gives when the server refuses the key", async () => {
			await addOllamaAtWrongAddress();

			const rejected = new DiscoveryCredentialsRejected({
				status: 401,
				statusText: "Unauthorized",
			});
			servers[wrongAddress] = rejected;
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));

			await screen.findByRole("heading", { name: "Couldn't load models" });
			expect(screen.getByRole("alert").textContent).toBe(rejected.userMessage);
			expect(screen.getByRole("button", { name: "Edit provider" })).toBeDefined();
		});

		it("tries again, and asks for a chat model once the server lists only others", async () => {
			await addOllamaAtWrongAddress();

			servers[wrongAddress] = [embedder];
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));
			await screen.findByRole("heading", { name: "No chat models available" });
			expect(screen.queryByRole("alert")).toBeNull();

			servers[wrongAddress] = [llama];
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));
			fireEvent.click(await screen.findByRole("button", { name: llama.modelId }));
			fireEvent.click(screen.getByRole("button", { name: "Continue" }));

			// Bots can use the model only once the provider, off since it didn't answer, is on.
			await screen.findByRole("heading", { name: "Make your first bot" });
			expect(client.api.modelProviders.update).toHaveBeenLastCalledWith(
				expect.objectContaining({ payload: { changes: { active: true } } }),
			);
		});
	});

	it("asks somebody with an invitation to sign in first, keeping the invitation", async () => {
		const { router } = mount("/invitations/an-invitation", { member: null });

		await screen.findByText(/invited to a workspace/);
		await waitFor(() => {
			expect(router.state.location.search).toEqual({ invitation: "an-invitation" });
		});
	});

	it("opens an invitation from a link emailed before invitations moved to /invitations", async () => {
		const { router } = mount("/invite/an-invitation", { member: null });

		await screen.findByText(/invited to a workspace/);
		await waitFor(() => {
			expect(router.state.location.search).toEqual({ invitation: "an-invitation" });
		});
	});

	async function createAccount(name: string, email: string) {
		fireEvent.click(await screen.findByRole("button", { name: "Create an account" }));
		fireEvent.change(await screen.findByLabelText("Name"), {
			target: { value: name },
		});
		fireEvent.change(screen.getByLabelText("Email"), {
			target: { value: email },
		});
		fireEvent.change(screen.getByLabelText("Password"), {
			target: { value: "correct-horse" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Create account" }));
	}

	it("points an invitee's verification link back at the invitation", async () => {
		client.auth.signUp.mockResolvedValue({ token: null, member: sam });
		mount("/invitations/an-invitation", { member: null });

		await createAccount("Sam", "sam@example.com");

		await screen.findByText("Check your email");
		expect(document.title).toBe("Check your email - Sugabots");
		expect(client.auth.signUp).toHaveBeenCalledWith({
			name: "Sam",
			email: "sam@example.com",
			password: "correct-horse",
			callbackURL: `${window.location.origin}/invitations/an-invitation`,
		});
	});

	it("shows why a sign-up was refused rather than asking for verification", async () => {
		client.auth.signUp.mockRejectedValue(
			failureForStatus(
				403,
				UserText.unchecked(
					"Sign-up is by invitation only. Ask someone in a workspace to invite you.",
				),
			),
		);
		mount("/", { member: null });

		await createAccount("Eve", "eve@example.com");

		await screen.findByText(/invitation only/);
		expect(screen.queryByText("Check your email")).toBeNull();
	});

	it("asks an unverified account to open its link when it logs in", async () => {
		client.auth.signIn.mockRejectedValue(
			failureForStatus(403, UserText.unchecked("Email not verified"), "EMAIL_NOT_VERIFIED"),
		);
		mount("/", { member: null });

		fireEvent.change(await screen.findByLabelText("Email"), {
			target: { value: "sam@example.com" },
		});
		fireEvent.change(screen.getByLabelText("Password"), {
			target: { value: "correct-horse" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

		await screen.findByText("Check your email");
	});

	it("signs a new account in at once when no verification is needed", async () => {
		client.auth.signUp.mockResolvedValue({ token: "a-session", member: sam });
		const refresh = vi.fn().mockResolvedValue(undefined);
		mount("/invitations/an-invitation", { member: null, refresh });

		await createAccount("Sam", "sam@example.com");

		await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
		expect(screen.queryByText("Check your email")).toBeNull();
	});

	it("tells an invitee to verify rather than blaming the address", async () => {
		const unverified = new EmailUnverified();
		client.api.workspaces.invitation.mockReturnValue(
			Effect.fail(
				new Forbidden({
					message: unverified.userMessage,
					error: { _tag: unverified._tag, userMessage: unverified.userMessage, isRetryable: false },
				}),
			),
		);

		mount("/invitations/an-invitation");

		expect((await screen.findByRole("alert")).textContent).toContain(
			"Verify your email address before accepting",
		);
	});

	it("does not retry an accepted invitation when continuing initially fails", async () => {
		client.api.workspaces.invitation.mockReturnValue(
			Effect.succeed({
				status: "pending",
				workspaceName: "Nitric",
				inviterName: "Sam",
				role: "editor",
			}),
		);
		const refresh = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new Error("Offline"))
			.mockResolvedValueOnce(undefined);
		const { router } = mount("/invitations/an-invitation", { refresh });

		fireEvent.click(await screen.findByRole("button", { name: "Accept invitation" }));

		await screen.findByText("Invitation accepted");
		expect((await screen.findByRole("alert")).textContent).toContain(
			"The invitation was accepted, but we couldn't continue",
		);
		expect(client.api.workspaces.acceptInvitation).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByRole("button", { name: "Continue" }));

		await waitFor(() => expect(router.state.location.pathname).toBe("/suga/home"));
		expect(client.api.workspaces.acceptInvitation).toHaveBeenCalledOnce();
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	it("opens the workspace just joined, though the list the session started with lacks it", async () => {
		const joined = {
			id: "0199a3a0-0000-7000-8000-0000000000f9",
			name: "Nitric",
			slug: "nitric",
			setUpAt: "2026-09-01T00:00:00.000Z",
		};
		client.api.workspaces.invitation.mockReturnValue(
			Effect.succeed({
				status: "pending",
				workspaceName: "Nitric",
				inviterName: "Sam",
				role: "editor",
			}),
		);
		client.api.workspaces.acceptInvitation.mockImplementation(() => {
			client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, joined]));
			return Effect.succeed({ workspaceId: joined.id });
		});
		// As main.tsx starts a session: with the workspaces /me answered with.
		const queries = createQueryClient();
		queries.setQueryData(workspacesQuery.queryKey, [workspace]);
		const { router } = mount("/invitations/an-invitation", {
			queries,
			refresh: vi.fn().mockResolvedValue(undefined),
		});

		await screen.findByText("You have been invited to Nitric.");
		fireEvent.click(screen.getByRole("button", { name: "Accept invitation" }));

		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/nitric(\/|$)/));
	});

	it("leads back into the workspace from an invitation already accepted", async () => {
		client.api.workspaces.invitation.mockReturnValue(
			Effect.succeed({ status: "accepted", workspaceId: workspace.id }),
		);
		const refresh = vi.fn().mockResolvedValue(undefined);
		const { router } = mount("/invitations/an-invitation", { refresh });

		await waitFor(() => expect(router.state.location.pathname).toBe("/suga/home"));
		expect(client.api.workspaces.acceptInvitation).not.toHaveBeenCalled();
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("awaits signing in and reports its failure", async () => {
		client.auth.signIn.mockResolvedValue(undefined);
		const refresh = vi.fn().mockRejectedValue(new Error("Offline"));
		mount("/sign-in", { member: null, refresh });
		fireEvent.change(await screen.findByLabelText("Email"), {
			target: { value: "sam@example.com" },
		});
		fireEvent.change(screen.getByLabelText("Password"), {
			target: { value: "password" },
		});

		fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

		expect((await screen.findByRole("alert")).textContent).toContain("Couldn't reach Sugabots");
		expect(refresh).toHaveBeenCalledOnce();
	});

	it("says so when the bot in the address is not there", async () => {
		mount("/suga/bots/missing");

		await screen.findByText("Bot not found");
		expect(document.title).toBe("Bot not found - Suga Workspace");
	});

	it.each([linearPage, `/suga/chats/${chatWith(linear).id}`])(
		"retries the failed sidebar requests before opening %s",
		async (path) => {
			onWideScreen();
			const unavailable = Effect.fail(new Forbidden({ message: userText`Unavailable` }));
			client.api.projects.list.mockReturnValue(unavailable);
			client.api.computerProviders.access.mockReturnValue(unavailable);
			mount(path);

			await screen.findByText("Couldn't load your workspace");
			expect(screen.queryByRole("navigation", { name: "Sidebar" })).toBeNull();
			client.api.projects.list.mockReturnValue(Effect.succeed(projects));
			client.api.computerProviders.access.mockReturnValue(Effect.succeed({ enabled: false }));
			fireEvent.click(screen.getByRole("button", { name: "Try again" }));
			await screen.findByRole("navigation", { name: `${linear.name}'s pages` });
			expect(client.api.bots.list).toHaveBeenCalledTimes(1);
		},
	);

	it("says so when the project in the address is not there", async () => {
		mount("/suga/projects/missing");

		await screen.findByText("Project not found");
	});
});

describe("creating a project", () => {
	it("hides New project from a viewer", async () => {
		onWideScreen();
		apiAnswers({ role: "viewer" });
		mount("/suga/projects");

		// Waiting on the projects waits on the answers the controls beside them are drawn from.
		await screen.findAllByRole("link", { name: /Suga-Team/ });

		expect(screen.queryByRole("button", { name: "New project" })).toBeNull();
	});

	async function openNewProject() {
		fireEvent.click(await listButton("New project"));
	}

	it("creates a project without a bot, picks an unused color and opens it", async () => {
		onWideScreen();
		const made = {
			...projects[0],
			id: "new",
			name: "Platform",
			slug: "platform",
			leadBotId: null,
			botCount: 0,
		};
		client.api.projects.create.mockReturnValue(Effect.succeed(made));

		const { router } = mount("/suga/projects");
		await openNewProject();

		const dialog = await screen.findByRole("dialog", { name: "New project" });
		fireEvent.change(within(dialog).getByLabelText("Project name"), {
			target: { value: "Platform" },
		});

		client.api.projects.list.mockReturnValue(Effect.succeed([...projects, made]));
		within(dialog).getByRole("button", { name: "Create project" }).click();

		await waitFor(() => {
			expect(client.api.projects.create).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				// Its color is the one the workspace's green and blue projects leave first.
				payload: {
					name: "Platform",
					color: "plum",
					visibility: "public",
					description: null,
				},
			});
		});
		await waitFor(() =>
			expect(router.state.location.pathname).toMatch(/^\/suga\/projects\/platform/),
		);
	});

	it("says so when the address is already taken, and keeps the form open", async () => {
		onWideScreen();
		client.api.projects.create.mockReturnValue(
			Effect.fail(new Conflict({ message: userText`already exists` })),
		);

		mount("/suga/projects");
		await openNewProject();

		const dialog = await screen.findByRole("dialog", { name: "New project" });
		fireEvent.change(within(dialog).getByLabelText("Project name"), {
			target: { value: "Sales" },
		});
		within(dialog).getByRole("button", { name: "Create project" }).click();

		await within(dialog).findByRole("alert");
		screen.getByRole("dialog", { name: "New project" });
	});
});

describe("creating a bot", () => {
	it("offers an editor the same New bot action as an admin", async () => {
		mount("/suga/bots");

		await listButton("New bot");
		cleanup();

		apiAnswers({ role: "editor" });
		mount("/suga/bots");

		await listButton("New bot");
	});

	it("keeps deleting projects to those allowed them", async () => {
		mount(`/suga/projects/${projects[0]?.slug}/settings`);

		await screen.findByRole("button", { name: "Delete project" });
		cleanup();

		apiAnswers({ role: "viewer" });
		mount(`/suga/projects/${projects[0]?.slug}/settings`);
		await screen.findByRole("heading", { name: "Settings" });

		expect(screen.queryByRole("button", { name: "Delete project" })).toBeNull();
	});

	it("creates a bot with the avatar and color chosen, and opens it", async () => {
		onWideScreen();
		const made = {
			...linear,
			id: "0199a3a0-0000-7000-8000-0000000000c9",
			name: "Release Coordinator",
			handle: "release-coordinator",
			address: "release-coordinator",
			model: MODELS[0] as string,
		};
		client.api.bots.create.mockReturnValue(Effect.succeed(made));
		const { router } = mount("/suga/bots");
		(await listButton("New bot")).click();

		const dialog = await screen.findByRole("dialog", { name: "New bot" });
		fireEvent.change(within(dialog).getByLabelText("Name"), {
			target: { value: `  ${made.name}  ` },
		});
		fireEvent.click(within(dialog).getByRole("button", { name: "Color, shape and eyes" }));
		fireEvent.click(within(dialog).getByRole("radio", { name: "orange" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
		client.api.bots.list.mockReturnValue(Effect.succeed([...bots, made]));
		within(dialog).getByRole("button", { name: "Start setup chat" }).click();

		await waitFor(() => {
			expect(client.api.bots.create).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				// The avatars on offer are drawn at random; the color is the one chosen.
				payload: {
					name: made.name,
					model: made.model,
					visibility: "personal",
					color: "orange",
					shape: expect.any(String),
					eyes: expect.any(String),
				},
			});
		});
		await waitFor(() =>
			expect(router.state.location.pathname.startsWith(`/suga/bots/${made.handle}`)).toBe(true),
		);
		expect(screen.queryByRole("dialog", { name: "New bot" })).toBeNull();
		expect((await screen.findAllByText(made.name)).length).toBeGreaterThan(0);
	});

	it("keeps a duplicate-name error in the creation form", async () => {
		client.api.bots.create.mockReturnValue(
			Effect.fail(new Conflict({ message: userText`already exists` })),
		);
		mount("/suga/bots");
		(await listButton("New bot")).click();

		const dialog = await screen.findByRole("dialog", { name: "New bot" });
		fireEvent.change(within(dialog).getByLabelText("Name"), {
			target: { value: linear.name },
		});
		within(dialog).getByRole("button", { name: "Start setup chat" }).click();

		expect((await within(dialog).findByRole("alert")).textContent).toContain(
			"A bot with that name already exists",
		);
		screen.getByRole("dialog", { name: "New bot" });
	});
});

describe("workspace settings", () => {
	const [openai, anthropic] = modelProviders as [ModelProvider, ModelProvider];
	const providerPage = (provider: { id: string }) => `/suga/settings/providers/${provider.id}`;
	const providerSettings = (provider: { id: string }) => `providers/${provider.id}`;

	it("lists a connected provider as Connected, and opens it", async () => {
		const { router } = mount("/suga/settings/providers");

		const row = await screen.findByRole("link", { name: /Anthropic/ });
		expect(row.textContent).toContain("API key set");
		expect(row.textContent).toContain("Connected");
		fireEvent.click(row);

		await waitFor(() => expect(settingsOpenIn(router)).toBe(providerSettings(anthropic)));
		await screen.findByRole("heading", { name: "Anthropic" });
	});

	it("switches a model off without moving it", async () => {
		// One that neither new bots nor the system bots use, which would hold it on.
		const model = {
			...(anthropic.models[0] as ProviderModel),
			id: "0199a3a0-0000-7000-8000-0000000000d3",
			modelId: "claude-haiku-4-5",
		};
		client.api.modelProviders.list.mockReturnValue(
			Effect.succeed([openai, { ...anthropic, models: [...anthropic.models, model] }]),
		);
		client.api.modelProviders.updateModel.mockReturnValue(Effect.void);
		mount(providerPage(anthropic));

		const toggle = await screen.findByRole("switch", { name: `Bots can use ${model.modelId}` });
		await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
		fireEvent.click(toggle);

		await waitFor(() =>
			expect(client.api.modelProviders.updateModel).toHaveBeenCalledWith({
				params: { workspace: workspace.id, providerId: anthropic.id, modelId: model.id },
				payload: { changes: { enabled: false } },
			}),
		);
	});

	it("asks for the bots again once a model is switched on, which may give Personal Assistants theirs", async () => {
		const model = {
			...(anthropic.models[0] as ProviderModel),
			id: "0199a3a0-0000-7000-8000-0000000000d3",
			modelId: "claude-haiku-4-5",
			enabled: false,
		};
		client.api.modelProviders.list.mockReturnValue(
			Effect.succeed([openai, { ...anthropic, models: [...anthropic.models, model] }]),
		);
		client.api.modelProviders.updateModel.mockReturnValue(Effect.void);
		mount(providerPage(anthropic));
		const toggle = await screen.findByRole("switch", { name: `Bots can use ${model.modelId}` });
		await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
		const botsAsked = client.api.bots.list.mock.calls.length;

		fireEvent.click(toggle);

		await waitFor(() => expect(client.api.modelProviders.updateModel).toHaveBeenCalled());
		await waitFor(() => expect(client.api.bots.list.mock.calls.length).toBeGreaterThan(botsAsked));
	});

	it("shows the system bots' model, and sets it for all of them at once", async () => {
		client.api.systemBots.update.mockReturnValue(Effect.succeed(systemBots[0]));
		const { router } = mount("/suga/settings/providers");

		fireEvent.click(await screen.findByRole("link", { name: /Default for system bots/ }));
		await waitFor(() => expect(settingsOpenIn(router)).toBe("providers/system"));
		fireEvent.click(await screen.findByRole("button", { name: "gpt-5" }));

		await waitFor(() => {
			for (const key of ["compact"]) {
				expect(client.api.systemBots.update).toHaveBeenCalledWith({
					params: { workspace: workspace.id, key },
					payload: { model: "gpt-5" },
				});
			}
		});
	});

	const ollama = {
		...openai,
		id: "0199a3a0-0000-7000-8000-0000000000da",
		builtIn: "ollama" as const,
		name: "Ollama",
		baseUrl: "http://127.0.0.1:11434/v1",
		hasApiKey: false,
		status: "untested" as const,
		models: [],
	};

	function mountOllama(provider: typeof ollama = ollama) {
		client.api.modelProviders.list.mockReturnValue(Effect.succeed([provider]));
		client.api.modelProviders.update.mockReturnValue(Effect.succeed(provider));
		mount(providerPage(provider));
	}

	const patched = () => client.api.modelProviders.update;

	it("shows a server you run by its address, with no key needed", async () => {
		mountOllama();

		await screen.findByText(ollama.baseUrl);
		screen.getByText("None");
		expect(screen.getByRole("button", { name: "Refresh list" }).hasAttribute("disabled")).toBe(
			false,
		);
	});

	it("saves the server somebody types, completing it into a base URL", async () => {
		mountOllama();

		fireEvent.click(await screen.findByRole("button", { name: "Change" }));
		const serverUrl = screen.getByLabelText("Server URL") as HTMLInputElement;
		expect(serverUrl.value).toBe(ollama.baseUrl);
		fireEvent.change(serverUrl, { target: { value: "studio.local:9000" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		await waitFor(() => {
			expect(patched()).toHaveBeenCalledWith({
				params: { workspace: workspace.id, providerId: ollama.id },
				payload: { changes: { baseUrl: "http://studio.local:9000/v1" } },
			});
		});
	});

	it("refuses to save an address it cannot read, and says so", async () => {
		mountOllama();

		fireEvent.click(await screen.findByRole("button", { name: "Change" }));
		fireEvent.change(screen.getByLabelText("Server URL"), {
			target: { value: "my ollama server" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Save" }));

		await screen.findByText(/isn't a server address/);
		expect(patched()).not.toHaveBeenCalled();
	});

	it("removes a key that was set, rather than only replacing it", async () => {
		mountOllama({ ...ollama, hasApiKey: true });

		fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

		await waitFor(() => {
			expect(patched()).toHaveBeenCalledWith({
				params: { workspace: workspace.id, providerId: ollama.id },
				payload: { changes: { apiKey: null } },
			});
		});
	});

	it("adds a custom provider, which needs no key", async () => {
		const provider = {
			...openai,
			id: "0199a3a0-0000-7000-8000-0000000000cf",
			builtIn: null,
			name: "Local gateway",
			baseUrl: "http://localhost:11434/v1",
			hasApiKey: false,
			status: "missing_key" as const,
			models: [],
		};
		client.api.modelProviders.create.mockReturnValue(Effect.succeed(provider));
		const { router } = mount("/suga/settings/providers");

		fireEvent.click(await screen.findByRole("button", { name: /^Add a provider/ }));
		const dialog = await screen.findByRole("dialog", { name: "Add provider" });
		fireEvent.click(within(dialog).getByRole("button", { name: /Custom provider/ }));
		const step = await screen.findByRole("dialog", { name: "Custom provider" });
		fireEvent.change(within(step).getByLabelText("Name"), { target: { value: provider.name } });
		fireEvent.change(within(step).getByLabelText("Server URL"), {
			target: { value: provider.baseUrl },
		});
		fireEvent.click(within(step).getByRole("radio", { name: "Anthropic" }));
		fireEvent.click(within(step).getByRole("button", { name: "Add" }));

		await waitFor(() => {
			expect(client.api.modelProviders.create).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				payload: {
					provider: {
						name: provider.name,
						baseUrl: provider.baseUrl,
						apiFormat: "anthropic",
						apiKey: undefined,
						customHeaders: [],
					},
				},
			});
		});
		await waitFor(() => expect(settingsOpenIn(router)).toBe(providerSettings(provider)));
	});

	it("offers the built-in providers, minus what is connected, and adds one by its key", async () => {
		const groq = {
			...openai,
			id: "0199a3a0-0000-7000-8000-0000000000d1",
			builtIn: "groq" as const,
			name: "Groq",
			baseUrl: "https://api.groq.com/openai/v1",
			models: [],
		};
		client.api.modelProviders.create.mockReturnValue(Effect.succeed(groq));
		mount("/suga/settings/providers");

		fireEvent.click(await screen.findByRole("button", { name: /^Add a provider/ }));
		const dialog = await screen.findByRole("dialog", { name: "Add provider" });
		expect(within(dialog).queryByRole("button", { name: /^OpenAI/ })).toBeNull();

		fireEvent.click(within(dialog).getByRole("button", { name: /^Groq/ }));
		const step = await screen.findByRole("dialog", { name: "Groq" });
		const add = within(step).getByRole("button", { name: "Add" });
		expect(add.hasAttribute("disabled")).toBe(true);
		fireEvent.change(within(step).getByLabelText("API key"), { target: { value: "gsk-test" } });
		fireEvent.click(add);

		await waitFor(() => {
			expect(client.api.modelProviders.create).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				payload: { provider: { builtIn: "groq", apiKey: "gsk-test" } },
			});
		});
	});

	it("reconnects a starting provider that was disconnected, rather than making another", async () => {
		client.api.modelProviders.list.mockReturnValue(
			Effect.succeed([{ ...openai, active: false, hasApiKey: false }, anthropic]),
		);
		client.api.modelProviders.update.mockReturnValue(Effect.succeed(openai));
		mount("/suga/settings/providers");

		fireEvent.click(await screen.findByRole("button", { name: /^Add a provider/ }));
		const dialog = await screen.findByRole("dialog", { name: "Add provider" });
		fireEvent.click(within(dialog).getByRole("button", { name: /^OpenAI/ }));
		const step = await screen.findByRole("dialog", { name: "OpenAI" });
		fireEvent.change(within(step).getByLabelText("API key"), { target: { value: "sk-new" } });
		fireEvent.click(within(step).getByRole("button", { name: "Add" }));

		await waitFor(() =>
			expect(patched()).toHaveBeenCalledWith({
				params: { workspace: workspace.id, providerId: openai.id },
				payload: { changes: { active: true, apiKey: "sk-new" } },
			}),
		);
		expect(client.api.modelProviders.create).not.toHaveBeenCalled();
	});

	it("always lists the popular providers, with Connect opening straight to the one's key", async () => {
		client.api.modelProviders.list.mockReturnValue(
			Effect.succeed([{ ...openai, active: false, hasApiKey: false }, anthropic]),
		);
		client.api.modelProviders.update.mockReturnValue(Effect.succeed(openai));
		mount("/suga/settings/providers");

		const providers = await screen.findByRole("region", { name: "Providers" });
		await within(providers).findByText("API key set");
		// OpenRouter and Gemini aren't in the workspace at all, and are listed anyway.
		for (const name of ["OpenRouter", "OpenAI", "Google Gemini"]) {
			within(providers).getByText(name);
		}
		expect(within(providers).getAllByText("Not connected")).toHaveLength(3);
		const connects = within(providers).getAllByRole("button", { name: "Connect" });
		expect(connects).toHaveLength(3);
		// Connected first: Anthropic leads the ones still to connect, though it is second of the popular four.
		const anthropicRow = within(providers).getByRole("link", { name: /^Anthropic/ });
		expect(
			anthropicRow.compareDocumentPosition(connects[0] as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
		).toBeTruthy();

		// Then OpenRouter, OpenAI, Gemini, still to connect: the second Connect is OpenAI's.
		fireEvent.click(connects[1] as HTMLElement);
		const step = await screen.findByRole("dialog", { name: "OpenAI" });
		fireEvent.change(within(step).getByLabelText("API key"), { target: { value: "sk-new" } });
		fireEvent.click(within(step).getByRole("button", { name: "Add" }));

		await waitFor(() =>
			expect(patched()).toHaveBeenCalledWith({
				params: { workspace: workspace.id, providerId: openai.id },
				payload: { changes: { active: true, apiKey: "sk-new" } },
			}),
		);
	});

	it("disconnects a starting provider by taking its key away, after asking", async () => {
		client.api.modelProviders.update.mockReturnValue(Effect.succeed(openai));
		const { router } = mount(providerPage(openai));

		fireEvent.click(await screen.findByRole("button", { name: "Disconnect OpenAI" }));
		await screen.findByRole("heading", { name: "Disconnect OpenAI?" });
		fireEvent.click(screen.getByRole("button", { name: "Disconnect" }));

		await waitFor(() =>
			expect(patched()).toHaveBeenCalledWith({
				params: { workspace: workspace.id, providerId: openai.id },
				payload: { changes: { active: false, apiKey: null } },
			}),
		);
		expect(client.api.modelProviders.remove).not.toHaveBeenCalled();
		await waitFor(() => expect(settingsOpenIn(router)).toBe("providers"));
	});

	it("replaces a key, and says where a provider test failed", async () => {
		client.api.modelProviders.test.mockReturnValue(
			Effect.fail(new InternalServerError({ message: userText`Provider unavailable` })),
		);
		mount(providerPage(openai));

		fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
		screen.getByLabelText("OpenAI API key");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		fireEvent.click(screen.getByRole("button", { name: "Test provider" }));

		expect((await screen.findByRole("alert")).textContent).toContain("Provider unavailable");
		expect(screen.getByRole("button", { name: "Test provider" }).hasAttribute("disabled")).toBe(
			false,
		);
	});

	it("keeps a manual model form open when adding the model fails", async () => {
		const custom = {
			...openai,
			id: "0199a3a0-0000-7000-8000-0000000000cf",
			builtIn: null,
			name: "Local gateway",
			baseUrl: "http://localhost:11434/v1",
			models: [],
		};
		client.api.modelProviders.list.mockReturnValue(Effect.succeed([custom]));
		client.api.modelProviders.addModel.mockReturnValue(
			Effect.fail(new InternalServerError({ message: userText`Could not add model` })),
		);
		mount(providerPage(custom));
		fireEvent.click(await screen.findByRole("button", { name: "Add model" }));
		fireEvent.change(screen.getByLabelText("Model ID"), {
			target: { value: "local-model" },
		});

		fireEvent.click(screen.getByRole("button", { name: "Add" }));

		expect((await screen.findByRole("alert")).textContent).toContain("Could not add model");
		expect((screen.getByLabelText("Model ID") as HTMLInputElement).value).toBe("local-model");
	});

	const openInviteMembersPanel = async () => {
		fireEvent.click(await listButton("Invite members"));
		return screen.findByRole("dialog", { name: "Invite members" });
	};

	const junoMembership = "0199a3a0-0000-7000-8000-0000000000d2";
	const junoPage = `/suga/settings/members/${junoMembership}`;
	const samPage = "/suga/settings/members/0199a3a0-0000-7000-8000-0000000000d1";

	it("keeps the invitation draft when a background access check fails", async () => {
		const queries = createQueryClient();
		queries.setQueryDefaults(["workspace-standing"], { retry: false });
		mount("/suga/settings/members", { queries });
		const panel = await openInviteMembersPanel();
		fireEvent.change(within(panel).getByLabelText("Email addresses"), {
			target: { value: "kim@example.com" },
		});
		client.api.workspaceAccess.mockReturnValueOnce(
			Effect.fail(new InternalServerError({ message: userText`Unavailable` })),
		);
		await act(async () => {
			await queries.invalidateQueries({ queryKey: ["workspace-standing"] });
			// Let React Query deliver the failed refresh to the open settings page.
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		screen.getByDisplayValue("kim@example.com");
	});

	it("invites every address typed, with the role chosen", async () => {
		apiAnswers({ role: "owner" });
		client.api.workspaces.invite.mockReturnValue(Effect.succeed({ id: "an-invitation" }));
		mount("/suga/settings/members");
		const panel = await openInviteMembersPanel();

		fireEvent.change(within(panel).getByLabelText("Email addresses"), {
			target: { value: "juno@example.com, kim@example.com" },
		});
		fireEvent.click(within(panel).getByRole("radio", { name: "Admin" }));
		fireEvent.click(within(panel).getByRole("button", { name: "Send" }));

		await waitFor(() => {
			expect(client.api.workspaces.invite).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				payload: { email: "juno@example.com", role: "admin", resend: undefined },
			});
			expect(client.api.workspaces.invite).toHaveBeenCalledWith(
				expect.objectContaining({
					payload: expect.objectContaining({ email: "kim@example.com", role: "admin" }),
				}),
			);
		});
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Invite members" })).toBeNull(),
		);
		const next = within(await openInviteMembersPanel());
		expect((next.getByLabelText("Email addresses") as HTMLInputElement).value).toBe("");
		expect(next.getByRole("radio", { name: "Member", checked: true })).toBeTruthy();
	});

	it("keeps only the addresses that were refused, saying why", async () => {
		client.api.workspaces.invite.mockImplementation(
			({ payload }: { payload: { email: string } }) =>
				payload.email === "kim@example.com"
					? Effect.die(new Error("Offline"))
					: Effect.succeed({ id: "an-invitation" }),
		);
		mount("/suga/settings/members");
		const panel = await openInviteMembersPanel();
		const emails = within(panel).getByLabelText("Email addresses");
		fireEvent.change(emails, { target: { value: "juno@example.com kim@example.com" } });

		fireEvent.click(within(panel).getByRole("button", { name: "Send" }));

		expect((await within(panel).findByRole("alert")).textContent).toContain("kim@example.com");
		expect((emails as HTMLInputElement).value).toBe("kim@example.com");
	});

	it("lists each member with their role, and opens their page", async () => {
		const { router } = mount("/suga/settings/members");

		const row = await screen.findByRole("link", { name: new RegExp(juno.name) });
		expect(row.textContent).toContain("Member");
		expect(screen.getByRole("link", { name: new RegExp(sam.name) }).textContent).toContain("(you)");
		fireEvent.click(row);

		await waitFor(() => expect(settingsOpenIn(router)).toBe(`members/${junoMembership}`));
		await screen.findByRole("heading", { name: juno.name });
	});

	it("changes what somebody may do from their page", async () => {
		apiAnswers({ role: "owner" });
		mount(junoPage);

		fireEvent.click(await screen.findByRole("radio", { name: "Admin" }));

		await waitFor(() => {
			expect(client.api.workspaces.changeRole).toHaveBeenCalledWith({
				params: { workspace: workspace.id, membershipId: "0199a3a0-0000-7000-8000-0000000000d2" },
				payload: { role: "admin" },
			});
		});
	});

	it("refreshes a Private project grant from the member’s page before offering another change", async () => {
		const project = {
			id: "0199a3a0-0000-7000-8000-0000000000a3",
			name: "Finance",
			slug: "finance",
			visibility: "private",
			defaultBotId: null,
			botIds: [],
			members: [],
		};
		client.api.workspaces.listAccess.mockReturnValue(
			Effect.succeed({ projects: [project], bots: [] }),
		);
		client.api.workspaces.changeAccess.mockReturnValue(Effect.void);
		mount(junoPage);

		const name = `${juno.name} is in Finance, Private project (finance)`;
		const toggle = await screen.findByRole("switch", { name, checked: false });
		client.api.workspaces.listAccess.mockReturnValue(Effect.die(new Error("Offline")));
		fireEvent.click(toggle);

		const retry = await screen.findByRole("button", { name: "Refresh access" }, { timeout: 5000 });
		expect(client.api.workspaces.changeAccess).toHaveBeenCalledWith({
			params: { workspace: workspace.id },
			payload: {
				membershipId: junoMembership,
				change: { kind: "addMember", projectId: project.id },
			},
		});
		expect(screen.queryByRole("switch", { name })).toBeNull();

		const members = [{ membershipId: junoMembership, role: "contributor" }];
		client.api.workspaces.listAccess.mockReturnValue(
			Effect.succeed({ projects: [{ ...project, members }], bots: [] }),
		);
		fireEvent.click(retry);
		await screen.findByRole("switch", { name, checked: true });
	});

	it("confirms removal and clears the cleanup banner when the roster next refreshes", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		client.api.workspaces.removeMembership.mockReturnValueOnce(
			Effect.succeed({ cleanupPending: true }),
		);
		const { router } = mount(junoPage);

		fireEvent.click(await screen.findByRole("button", { name: "Remove from workspace" }));

		await screen.findByRole("heading", { name: `Remove ${juno.name}?` });
		screen.getByText(/Projects and bots they made stay/);
		expect(client.api.workspaces.removeMembership).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "Remove" }));

		await waitFor(() => {
			expect(client.api.workspaces.removeMembership).toHaveBeenCalledWith({
				params: { workspace: workspace.id, membershipId: "0199a3a0-0000-7000-8000-0000000000d2" },
			});
		});
		await waitFor(() => expect(settingsOpenIn(router)).toBe("members"));
		const banner = /computer cleanup will finish in the background/;
		await screen.findByText(banner);

		updates.emit(
			streamEvent("reach.changed", { about: { kind: "membership", memberId: juno.id } }),
		);
		await waitFor(() => expect(screen.queryByText(banner)).toBeNull());
	});

	it("keeps an Admin from changing their own role or removing themselves", async () => {
		mount(samPage);
		await screen.findByRole("heading", { name: sam.name });
		expect(screen.queryByRole("radio")).toBeNull();
		expect(screen.queryByRole("button", { name: "Remove from workspace" })).toBeNull();
	});

	it("lets a Member leave from preferences and opens another workspace without querying the old one", async () => {
		apiAnswers({ role: "editor" });
		const other = { ...workspace, id: "0199a3a0-0000-7000-8000-0000000000f9", slug: "nitric" };
		client.api.workspaces.list.mockReturnValue(Effect.succeed([workspace, other]));
		client.api.workspaces.leave.mockImplementation(() => {
			client.api.workspaces.list.mockReturnValue(Effect.succeed([other]));
			client.api.projects.list.mockClear();
			client.api.bots.list.mockClear();
			client.api.workspaceAccess.mockClear();
			return Effect.succeed({ cleanupPending: false });
		});
		const { router } = mount("/suga/settings/account");

		fireEvent.click(await screen.findByRole("button", { name: "Leave workspace" }));
		await screen.findByRole("heading", { name: `Leave ${workspace.name}?` });
		fireEvent.click(screen.getByRole("button", { name: "Leave" }));

		await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/nitric(\/|$)/));
		const askedOfTheLeftWorkspace = [
			...client.api.projects.list.mock.calls,
			...client.api.bots.list.mock.calls,
			...client.api.workspaceAccess.mock.calls,
		].filter(([request]) => request.params.workspace === workspace.id);
		expect(askedOfTheLeftWorkspace).toEqual([]);
	});

	it("lists an invitation that has not been accepted, and can withdraw it", async () => {
		mount("/suga/settings/members");

		await screen.findByText("dana@example.com");
		fireEvent.click(
			screen.getByRole("button", { name: "Revoke the invitation for dana@example.com" }),
		);

		await waitFor(() => {
			expect(client.api.workspaces.cancelInvitation).toHaveBeenCalledWith({
				params: { invitationId: "0199a3a0-0000-7000-8000-0000000000e1" },
			});
		});
	});

	it("sends an invitation again without retyping it", async () => {
		client.api.workspaces.invite.mockReturnValue(Effect.succeed({ id: "an-invitation" }));
		mount("/suga/settings/members");

		await screen.findByText("dana@example.com");
		fireEvent.click(screen.getByRole("button", { name: "Resend" }));

		await waitFor(() => {
			expect(client.api.workspaces.invite).toHaveBeenCalledWith({
				params: { workspace: workspace.id },
				payload: { email: "dana@example.com", role: "editor", resend: true },
			});
		});
		await screen.findByText("Sent again");
	});

	it("lets somebody with no workspace start their first one", async () => {
		onWideScreen();
		client.api.workspaces.list.mockReturnValue(Effect.succeed([]));
		client.api.workspaces.create.mockReturnValue(
			Effect.succeed({
				id: "0199a3a0-0000-7000-8000-0000000000f9",
				name: "Nitric",
				slug: "nitric",
			}),
		);
		const { router } = mount("/suga/settings");

		fireEvent.change(await screen.findByLabelText("Workspace name"), {
			target: { value: "Nitric" },
		});
		(await screen.findByRole("button", { name: "Continue" })).click();

		await waitFor(() => {
			expect(router.state.location.pathname).toBe("/workspace-setup");
			expect(client.api.workspaces.create).toHaveBeenCalledWith({
				payload: { name: "Nitric", slug: "nitric" },
			});
		});
	});

	it("keeps a rejected workspace name and creation form open", async () => {
		onWideScreen();
		client.api.workspaces.list.mockReturnValue(Effect.succeed([]));
		client.api.workspaces.create.mockReturnValue(Effect.die(new Error("Offline")));
		mount("/suga/settings");
		const name = await screen.findByLabelText("Workspace name");
		fireEvent.change(name, { target: { value: "Nitric" } });

		fireEvent.click(screen.getByRole("button", { name: "Continue" }));

		expect((await screen.findByRole("alert")).textContent).toContain("Couldn't reach Sugabots");
		expect((name as HTMLInputElement).value).toBe("Nitric");
		screen.getByRole("button", { name: "Continue" });
	});
});

describe("settings, over the page they were opened on", () => {
	/** Opens the workspace's settings from your menu at the sidebar's foot, rather than the bot's among its pages. */
	async function openWorkspaceSettings(sidebar: HTMLElement) {
		fireEvent.click(await within(sidebar).findByRole("button", { name: /^Account:/ }));
		const [workspace] = (await screen.findAllByRole("menuitem")).filter((item) =>
			item.hasAttribute("aria-haspopup"),
		);
		if (!workspace) throw new Error("No workspace in your menu");
		fireEvent.click(workspace);
		fireEvent.click(await screen.findByRole("menuitem", { name: "Workspace settings" }));
	}

	interface Opened {
		router: ReturnType<typeof mount>["router"];
		dialog: HTMLElement;
	}

	/** A bot's page, wide, and the parts of it that settings must leave as they are. */
	async function openBotPage() {
		onWideScreen();
		const { router } = mount(linearPage);
		const composer = await screen.findByLabelText(`Message ${linear.name}`);
		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		const botPages = await within(sidebar).findByRole("navigation", {
			name: `${linear.name}'s pages`,
		});
		return { router, composer, sidebar, botPages };
	}

	it("opens over a bot's page, keeping the page and the bot's sidebar beneath", async () => {
		const { router, composer, sidebar, botPages } = await openBotPage();

		await openWorkspaceSettings(sidebar);

		await screen.findByRole("dialog", { name: "Settings" });
		expect(router.state.location.pathname).toBe(linearPage);
		// The same elements, not the page drawn again or the workspace's sidebar in its place.
		expect(screen.getByLabelText(`Message ${linear.name}`)).toBe(composer);
		expect(sidebar.contains(botPages)).toBe(true);
		expect(sidebar.closest("[inert]")).not.toBeNull();
	});

	it.each([
		[
			"the ×",
			({ dialog }: Opened) =>
				fireEvent.click(within(dialog).getByRole("link", { name: "Close settings" })),
		],
		["Escape", () => fireEvent.keyDown(document, { key: "Escape" })],
		["the browser's Back", ({ router }: Opened) => router.history.back()],
	])("closes by %s onto the page as it was", async (_way, close) => {
		const { router, composer, sidebar } = await openBotPage();
		await openWorkspaceSettings(sidebar);
		const dialog = await screen.findByRole("dialog", { name: "Settings" });

		close({ router, dialog });

		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
		expect(router.state.location.href).toBe(linearPage);
		expect(screen.getByLabelText(`Message ${linear.name}`)).toBe(composer);
	});

	it("goes back from a tablet section to its list without adding a history entry", async () => {
		const { router, sidebar } = await openBotPage();
		await openWorkspaceSettings(sidebar);
		const list = await screen.findByRole("navigation", { name: "Settings sections" });
		fireEvent.click(await within(list).findByRole("link", { name: /^Members/ }));
		const dialog = await screen.findByRole("dialog", { name: "Settings" });
		await within(dialog).findByRole("heading", { name: "Members" });

		fireEvent.click(
			within(within(dialog).getByRole("region", { name: "Settings" })).getByRole("link", {
				name: "Settings",
			}),
		);
		await screen.findByRole("navigation", { name: "Settings sections" });
		router.history.back();

		await waitFor(() => expect(router.state.location.href).toBe(linearPage));
		expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull();
	});

	it("goes back from a member's page to Members on a tablet without adding a history entry", async () => {
		const { router, sidebar } = await openBotPage();
		await openWorkspaceSettings(sidebar);
		const list = await screen.findByRole("navigation", { name: "Settings sections" });
		fireEvent.click(await within(list).findByRole("link", { name: /^Members/ }));
		const dialog = await screen.findByRole("dialog", { name: "Settings" });
		fireEvent.click(await within(dialog).findByRole("link", { name: new RegExp(juno.name) }));
		await within(dialog).findByRole("heading", { name: juno.name });

		fireEvent.click(within(dialog).getByRole("link", { name: "Back to Members" }));
		await waitFor(() => expect(settingsOpenIn(router)).toBe("members"));
		router.history.back();

		// The list Members was opened from, not the member's page again.
		await waitFor(() => expect(settingsOpenIn(router)).toBe(""));
	});

	it("moves between sections and into a member's page over the same page, and closes onto it", async () => {
		const { router, composer, sidebar } = await openBotPage();
		const botTitle = "New chat - Suga Workspace";
		expect(document.title).toBe(botTitle);
		await openWorkspaceSettings(sidebar);
		const navigation = await screen.findByRole("navigation", { name: "Settings" });
		expect(document.title).toBe("Workspace settings - Suga Workspace");
		expect(document.head.querySelectorAll("title")).toHaveLength(1);

		fireEvent.click(await within(navigation).findByRole("link", { name: /^Members/ }));
		const dialog = await screen.findByRole("dialog", { name: "Settings" });
		fireEvent.click(await within(dialog).findByRole("link", { name: new RegExp(juno.name) }));
		await within(dialog).findByRole("heading", { name: juno.name });
		expect(document.title).toBe("Juno - Suga Workspace");
		expect(document.head.querySelectorAll("title")).toHaveLength(1);
		expect(router.state.location.pathname).toBe(linearPage);
		expect(screen.getByLabelText(`Message ${linear.name}`)).toBe(composer);

		fireEvent.click(within(dialog).getByRole("link", { name: "Close settings" }));

		await waitFor(() => expect(router.state.location.href).toBe(linearPage));
		await waitFor(() => expect(document.title).toBe(botTitle));
		expect(document.head.querySelectorAll("title")).toHaveLength(1);
		expect(screen.getByLabelText(`Message ${linear.name}`)).toBe(composer);
		// Back past every page of the settings, so the browser's Back leaves the bot's page too.
		expect(router.history.canGoBack()).toBe(false);
	});

	it.each([
		["a wide screen", onWideScreen, "/suga/settings/members", "/suga?settings=members"],
		["a phone", () => {}, "/suga/settings/members", "/suga/you?settings=members"],
		[
			"the phone Home address on a wide screen",
			onWideScreen,
			"/suga/home?settings=members",
			"/suga?settings=members",
		],
	])(
		"preserves the settings section when redirecting from %s",
		async (_where, screenSize, from, address) => {
			screenSize();
			const { router } = mount(from);

			await screen.findByRole("heading", { name: "Members" });
			expect(router.state.location.href).toBe(address);
			expect(document.title).toBe("Members - Suga Workspace");
		},
	);
});

describe("settings on a phone", () => {
	it("opens a section from You, and goes back to You", async () => {
		const { router } = mount("/suga/you");
		const you = await screen.findByRole("region", { name: "Settings" });

		fireEvent.click(await within(you).findByRole("link", { name: /^Members/ }));
		await screen.findByRole("heading", { name: "Members" });
		expect(router.state.location.href).toBe("/suga/you?settings=members");
		fireEvent.click(within(screen.getByRole("main")).getByRole("link", { name: "Back" }));

		await screen.findByRole("region", { name: "Settings" });
		expect(router.state.location.href).toBe("/suga/you");
		expect(router.history.canGoBack()).toBe(false);
	});

	it("opens the You tab's Settings: you first, then the workspace's sections", async () => {
		mount("/suga/settings");

		// The sidebar is drawn too, if hidden on a phone, so these look inside the tab's page.
		const settings = await screen.findByRole("region", { name: "Settings" });
		expect(
			(await within(settings).findByRole("link", { name: new RegExp(sam.name) })).getAttribute(
				"href",
			),
		).toBe("/suga/you?settings=account");
		expect(within(settings).getByRole("link", { name: "General" }).getAttribute("href")).toBe(
			"/suga/you?settings=general",
		);
		expect(
			within(settings)
				.getByRole("link", { name: /^Members/ })
				.getAttribute("href"),
		).toBe("/suga/you?settings=members");
	});

	it("lists Notifications under your account, and leads from it back there", async () => {
		mount("/suga/settings/account");

		const account = await screen.findByRole("region", { name: "Settings" });
		expect(
			(await within(account).findByRole("link", { name: "Notifications" })).getAttribute("href"),
		).toBe("/suga/you?settings=notifications");
		expect(within(account).getByRole("link", { name: "Back" }).getAttribute("href")).toBe(
			"/suga/you",
		);
		cleanup();

		mount("/suga/settings/notifications");
		const notifications = await screen.findByRole("region", { name: "Settings" });
		expect(
			(
				await within(notifications).findByRole("link", { name: "Back to your settings" })
			).getAttribute("href"),
		).toBe("/suga/you?settings=account");
	});

	it("opens General by name, with the way back to You", async () => {
		mount("/suga/settings/general");

		await screen.findByText("Your access");
		const page = screen.getByRole("main");
		expect(within(page).getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/suga/you");
	});
});

describe("the theme", () => {
	async function pickTheme(label: string, name: string) {
		open(await screen.findByRole("combobox", { name: label }));
		const option = await screen.findByRole("option", { name });
		fireEvent.pointerDown(option, { pointerType: "mouse" });
		fireEvent.click(option);
	}

	it("starts in light mode with Paper and Espresso selected", async () => {
		onWideScreen();
		mount("/suga/settings/account");

		await screen.findByRole("radio", { name: "Light", checked: true });
		expect(screen.getByRole("combobox", { name: "Light theme: Paper" }).textContent).toContain(
			"Paper",
		);
		expect(screen.getByRole("combobox", { name: "Dark theme: Espresso" }).textContent).toContain(
			"Espresso",
		);
		expect(document.documentElement.classList.contains("dark")).toBe(false);
		expect(document.documentElement.dataset.theme).toBe("paper");
	});

	it("lets you choose either theme without changing modes", async () => {
		onWideScreen();
		mount("/suga/settings/account");

		await pickTheme("Dark theme: Espresso", "Pine");
		expect(localStorage.getItem("sugabots-dark-theme")).toBe("pine");
		expect(document.documentElement.dataset.theme).toBe("paper");

		fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
		await waitFor(() => expect(document.documentElement.dataset.theme).toBe("pine"));
		await pickTheme("Light theme: Paper", "Oat");
		expect(localStorage.getItem("sugabots-light-theme")).toBe("oat");
		expect(localStorage.getItem("sugabots-theme")).toBe("dark");
		expect(document.documentElement.dataset.theme).toBe("pine");

		fireEvent.click(screen.getByRole("radio", { name: "Light" }));
		await waitFor(() => expect(document.documentElement.dataset.theme).toBe("oat"));
		expect(localStorage.getItem("sugabots-theme")).toBe("light");
	});

	it("switches between saved themes as the system changes", async () => {
		onWideScreen();
		const system = Object.assign(new EventTarget(), { matches: false });
		const matchMedia = window.matchMedia;
		vi.stubGlobal("matchMedia", (query: string) =>
			query === "(prefers-color-scheme: dark)" ? system : matchMedia(query),
		);
		localStorage.setItem("sugabots-theme", "system");
		localStorage.setItem("sugabots-light-theme", "pistachio");
		localStorage.setItem("sugabots-dark-theme", "dusk");
		mount("/suga/settings/account");

		await screen.findByRole("radio", { name: "System", checked: true });
		expect(screen.getByRole("combobox", { name: "Light theme: Pistachio" }).textContent).toContain(
			"Pistachio",
		);
		expect(screen.getByRole("combobox", { name: "Dark theme: Dusk" }).textContent).toContain(
			"Dusk",
		);
		expect(document.documentElement.dataset.theme).toBe("pistachio");

		function setSystemDark(matches: boolean) {
			act(() => {
				system.matches = matches;
				system.dispatchEvent(new Event("change"));
			});
		}

		setSystemDark(true);
		expect(document.documentElement.dataset.theme).toBe("dusk");
		setSystemDark(false);
		expect(document.documentElement.dataset.theme).toBe("pistachio");
	});

	it("follows changes from another tab without opening Account", async () => {
		mount(linearPage);
		await screen.findByRole("main");

		function changeInAnotherTab(key: string, newValue: string) {
			localStorage.setItem(key, newValue);
			fireEvent(window, new StorageEvent("storage", { key, newValue }));
		}

		changeInAnotherTab("sugabots-light-theme", "oat");
		expect(document.documentElement.dataset.theme).toBe("oat");
		changeInAnotherTab("sugabots-theme", "dark");
		expect(document.documentElement.dataset.theme).toBe("espresso");
		changeInAnotherTab("sugabots-dark-theme", "pine");
		expect(document.documentElement.dataset.theme).toBe("pine");
	});
});

describe("your account", () => {
	it("signs out, and re-asks who you are", async () => {
		client.auth.signOut.mockResolvedValue(undefined);
		const refresh = vi.fn();
		mount("/suga/settings/account", { refresh });

		fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));

		await waitFor(() => expect(client.auth.signOut).toHaveBeenCalled());
		// Dropping the token is not enough on its own: the guard reads the
		// session, so it has to be asked again before the route can send
		// anybody to the sign-in page.
		await waitFor(() => expect(refresh).toHaveBeenCalled());
	});

	it("changes your name when you leave the field, and re-asks who you are", async () => {
		client.auth.updateName.mockResolvedValue({ status: true });
		const refresh = vi.fn();
		mount("/suga/settings/account", { refresh });

		const name = await screen.findByRole("textbox", { name: "Name" });
		fireEvent.change(name, { target: { value: "  Samantha " } });
		fireEvent.blur(name);

		await waitFor(() => expect(client.auth.updateName).toHaveBeenCalledWith({ name: "Samantha" }));
		await waitFor(() => expect(refresh).toHaveBeenCalled());
	});

	it("shows your new name once the session has it, without a navigation", async () => {
		const router = createAppRouter({
			history: createMemoryHistory({ initialEntries: ["/suga/settings/account"] }),
		});
		const queries = createQueryClient();
		const signedInAs = (signedIn: CurrentUser) => (
			<TestApp
				router={router}
				queries={queries}
				session={{ user: signedIn, error: undefined, refresh: vi.fn() }}
			/>
		);
		const { rerender } = render(signedInAs(sam));
		await screen.findByDisplayValue(sam.name);

		rerender(signedInAs({ ...sam, name: "Samantha" }));

		await screen.findByDisplayValue("Samantha");
	});

	it("puts your name back, and says why, when the change is refused", async () => {
		const refusal = "That name can't be used.";
		client.auth.updateName.mockRejectedValue(failureForStatus(400, UserText.unchecked(refusal)));
		mount("/suga/settings/account");

		const name = await screen.findByRole("textbox", { name: "Name" });
		fireEvent.change(name, { target: { value: "Samantha" } });
		fireEvent.blur(name);

		await screen.findByText(refusal);
		expect((name as HTMLInputElement).value).toBe(sam.name);
	});
});

describe("project settings", () => {
	const [suga] = projects;
	if (!suga) throw new Error("fixture");
	const projectPage = `/suga/projects/${suga.slug}/settings`;
	const botsPage = `${projectPage}/bots`;
	const membersPage = `${projectPage}/members`;
	const manager = testProjectMember(sam, "manager");
	const managedBySam = Effect.succeed([manager, testProjectMember(juno, "contributor")]);

	it("lists only the project's own bots, with nothing to say about system bots", async () => {
		mount(botsPage);

		// The sidebar names each bot too, by a link to its project.
		const settings = await screen.findByRole("main");
		// Each row reads as the bot's name, then what it does.
		await within(settings).findByRole("link", { name: new RegExp(`^${linear.name}`) });
		expect(screen.queryByText("User bots")).toBeNull();
		expect(screen.queryByText("System bots")).toBeNull();
		expect(screen.queryByRole("link", { name: new RegExp(compaction.name) })).toBeNull();
	});

	it("takes a bot out of the project with a button beside its name, not inside its link", async () => {
		client.api.projects.removeBot.mockReturnValue(Effect.void);
		mount(botsPage);

		const remove = await screen.findByRole("button", { name: `Remove ${linear.name}` });
		expect(remove.closest("a")).toBeNull();
		fireEvent.click(remove);

		await waitFor(() =>
			expect(client.api.projects.removeBot).toHaveBeenCalledWith({
				params: { projectId: suga.id, botId: linear.id },
			}),
		);
	});

	it("adds somebody from the workspace", async () => {
		client.api.projects.listMembers.mockReturnValue(Effect.succeed([manager]));
		client.api.projects.addMember.mockReturnValue(Effect.void);
		mount(membersPage);

		open(await listButton("Add members"));
		fireEvent.click(await screen.findByRole("menuitem", { name: juno.name }));

		await waitFor(() =>
			expect(client.api.projects.addMember).toHaveBeenCalledWith({
				params: { projectId: suga.id },
				payload: { memberId: juno.id },
			}),
		);
	});

	it("asks before removing somebody from the project", async () => {
		client.api.projects.listMembers.mockReturnValue(managedBySam);
		client.api.projects.removeMember.mockReturnValue(Effect.void);
		mount(membersPage);

		fireEvent.click(await screen.findByRole("button", { name: `Remove ${juno.name}` }));

		await screen.findByRole("dialog", { name: `Remove ${juno.name} from ${suga.name}?` });
		expect(client.api.projects.removeMember).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "Remove" }));

		await waitFor(() =>
			expect(client.api.projects.removeMember).toHaveBeenCalledWith({
				params: { projectId: suga.id, memberId: juno.id },
			}),
		);
	});

	it("protects the last Manager and lets them promote a Contributor", async () => {
		client.api.projects.listMembers.mockReturnValue(managedBySam);
		client.api.projects.changeRole.mockReturnValue(Effect.void);
		mount(membersPage);
		const picker = await screen.findByRole("combobox", { name: `Project role for ${juno.name}` });
		expect(screen.queryByRole("combobox", { name: `Project role for ${sam.name}` })).toBeNull();
		expect(screen.queryByRole("button", { name: `Leave ${suga.name}` })).toBeNull();
		open(picker);
		const option = await screen.findByRole("option", { name: "Manager" });
		fireEvent.pointerDown(option, { pointerType: "mouse" });
		fireEvent.click(option);
		await waitFor(() =>
			expect(client.api.projects.changeRole).toHaveBeenCalledWith({
				params: { projectId: suga.id, memberId: juno.id },
				payload: { role: "manager" },
			}),
		);
	});

	it("lets a Contributor leave without being able to remove anyone", async () => {
		apiAnswers({ role: "editor" });
		client.api.projects.listMembers.mockReturnValue(
			Effect.succeed([testProjectMember(juno, "manager"), testProjectMember(sam, "contributor")]),
		);
		client.api.projects.leave.mockReturnValue(Effect.void);
		mount(membersPage);

		fireEvent.click(await screen.findByRole("button", { name: `Leave ${suga.name}` }));
		expect(screen.queryByRole("button", { name: `Remove ${juno.name}` })).toBeNull();

		await screen.findByRole("dialog", { name: `Leave ${suga.name}?` });
		fireEvent.click(screen.getByRole("button", { name: "Leave" }));

		await waitFor(() =>
			expect(client.api.projects.leave).toHaveBeenCalledWith({ params: { projectId: suga.id } }),
		);
	});

	it("says when everyone in the workspace is already in", async () => {
		client.api.projects.listMembers.mockReturnValue(managedBySam);
		mount(membersPage);

		open(await listButton("Add members"));

		await screen.findByRole("menuitem", {
			name: "Everyone in the workspace is here.",
		});
	});

	it("offers a viewer the lists and none of the controls", async () => {
		apiAnswers({ role: "viewer" });
		client.api.projects.listMembers.mockReturnValue(
			Effect.succeed([
				testProjectMember(juno, "manager"),
				testProjectMember(sam, "contributor", false),
			]),
		);
		mount(botsPage);
		await within(await screen.findByRole("main")).findByText(linear.name);
		cleanup();

		mount(membersPage);
		await within(await screen.findByRole("main")).findByText(sam.name);
		expect(screen.queryByRole("button", { name: "Add members" })).toBeNull();
		expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
		cleanup();

		mount(projectPage);
		await screen.findByRole("heading", { name: "Settings" });
		expect(screen.queryByRole("button", { name: "Delete project" })).toBeNull();
		expect(screen.queryByLabelText("Name")).toBeNull();
	});

	it("deletes the project after asking, and returns to the list", async () => {
		client.api.projects.remove.mockReturnValue(Effect.void);
		const { router } = mount(projectPage);

		fireEvent.click(await screen.findByRole("button", { name: "Delete project" }));
		expect(client.api.projects.remove).not.toHaveBeenCalled();
		fireEvent.click(await screen.findByRole("button", { name: "Delete" }));

		await waitFor(() =>
			expect(client.api.projects.remove).toHaveBeenCalledWith({
				params: { projectId: suga.id },
			}),
		);
		await waitFor(() => expect(router.state.location.pathname).toBe("/suga/projects"));
	});
});

describe("the app's badge", () => {
	const project = projects[0] as (typeof projects)[number];
	const waitingApproval: ApprovalRequest = {
		call: {
			type: "tool_call",
			id: "0199a3a0-0000-7000-8000-0000000004c1",
			tool: "linear__update_issue",
			input: { team: "Platform" },
			output: null,
			status: "awaiting_approval",
			error: null,
			atOffset: 0,
			startedAt: "2026-09-18T09:00:00.000Z",
			finishedAt: null,
			approval: {
				id: "approval-1",
				status: "pending",
				approvers: "chat",
				decidedByName: null,
				decidedAt: null,
			},
		},
		bot: {
			kind: "bot",
			id: linear.id,
			name: linear.name,
			handle: linear.handle,
			color: linear.color,
			eyes: linear.eyes,
			shape: "circle",
		},
		projectId: project.id,
		chatId: "0199a3a0-0000-7000-8000-0000000004b1",
		rootChatId: "0199a3a0-0000-7000-8000-0000000004b1",
	};

	/** The Badging API, which only Chromium browsers have. */
	function badging() {
		const setAppBadge = vi.fn(() => Promise.resolve());
		const clearAppBadge = vi.fn(() => Promise.resolve());
		Object.defineProperties(navigator, {
			setAppBadge: { configurable: true, value: setAppBadge },
			clearAppBadge: { configurable: true, value: clearAppBadge },
		});
		onTestFinished(() => {
			Reflect.deleteProperty(navigator, "setAppBadge");
			Reflect.deleteProperty(navigator, "clearAppBadge");
		});
		return { setAppBadge, clearAppBadge };
	}

	/** Running as an installed app, which Chrome and Edge report as standalone display. */
	function installedApp() {
		const matchMedia = window.matchMedia;
		vi.stubGlobal("matchMedia", (query: string) => ({
			...matchMedia(query),
			matches: query === "(display-mode: standalone)",
		}));
		onTestFinished(() => {
			vi.unstubAllGlobals();
		});
	}

	/** `count` approvals wait on the member, as the API counts them. */
	function approvalsWaiting(count: number) {
		client.api.chats.attention.mockReturnValue(
			Effect.succeed({
				waitingApprovals: count,
				unreadForYou: 0,
			}),
		);
	}

	it("counts approvals waiting on you on the app's icon and in the title", async () => {
		const { setAppBadge } = badging();
		approvalsWaiting(1);
		mount(linearPage);

		await waitFor(() => expect(document.title).toBe("(1) Linear Handler - Suga Workspace"));
		expect(setAppBadge).toHaveBeenCalledWith(1);
	});

	it("keeps the app name first and the count last as an installed window changes pages", async () => {
		installedApp();
		approvalsWaiting(1);
		const { router } = mount(linearPage);

		await waitFor(() => expect(document.title).toBe("Sugabots - Linear Handler (1)"));

		await router.navigate({ to: "/$workspace/projects", params: { workspace: workspace.slug } });
		await waitFor(() => expect(document.title).toBe("Sugabots - Projects (1)"));
	});

	it("leaves the icon and the title alone for unread messages that are not for you", async () => {
		const { setAppBadge } = badging();
		client.api.chats.attentionMarks.mockReturnValue(
			Effect.succeed({
				projects: {
					[project.id]: { unreadMessages: 2, needsApproval: false, failedAutomations: 0 },
				},
			}),
		);
		mount("/suga/projects");

		const sidebar = await screen.findByRole("navigation", { name: "Sidebar" });
		const projects = within(sidebar).getByRole("group", { name: "Projects" });
		await within(projects).findByText(/2 unread messages/);
		expect(document.title).toBe("Projects - Suga Workspace");
		expect(setAppBadge).not.toHaveBeenCalled();
	});

	it("clears the icon and the title once nothing is waiting", async () => {
		const { clearAppBadge } = badging();
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		approvalsWaiting(1);
		mount(linearPage);
		await waitFor(() => expect(document.title).toBe("(1) Linear Handler - Suga Workspace"));
		clearAppBadge.mockClear();

		approvalsWaiting(0);
		updates.emit(streamEvent("chat.changed", { chatId: waitingApproval.chatId ?? "" }));

		await waitFor(() => expect(document.title).toBe("Linear Handler - Suga Workspace"));
		expect(clearAppBadge).toHaveBeenCalled();
	});

	it("counts again what is waiting when the workspace's events start over", async () => {
		const updates = controlledEventStream();
		client.events.workspace.mockReturnValue(updates.stream);
		approvalsWaiting(1);
		mount(linearPage);
		await waitFor(() => expect(document.title).toBe("(1) Linear Handler - Suga Workspace"));

		approvalsWaiting(0);
		updates.emit(streamEvent("reset"));

		await waitFor(() => expect(document.title).toBe("Linear Handler - Suga Workspace"));
	});
});
