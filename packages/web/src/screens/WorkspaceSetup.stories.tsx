import type { CurrentUser } from "@sugabots/contracts";
import { testWorkspacePermissions } from "@sugabots/contracts/testing";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { type ReactNode, useEffect, useState } from "react";
import { expect, fn, type within } from "storybook/test";
import preview from "#storybook/preview";
import type { Session } from "@/lib/session.ts";
import { BOT_PERMISSIONS } from "@/shell/story-fixtures.test-support.ts";
import { SignIn } from "./SignIn.tsx";
import { WorkspaceSetup } from "./WorkspaceSetup.tsx";

const WORKSPACE = "0199a3a0-0000-7000-8000-000000000001";
const workspace = {
	id: WORKSPACE,
	name: "Nitric",
	slug: "nitric",
	timeZone: "UTC",
	setUpAt: "2026-09-01T00:00:00.000Z",
	createdAt: "2026-09-01T00:00:00.000Z",
};
const user: CurrentUser = {
	id: "0199a3a0-0000-7000-8000-000000000009",
	name: "Rowan Ellis",
	email: "rowan@example.com",
	image: null,
};
const session: Session = {
	user,
	error: undefined,
	refresh: async () => {},
};
const placeholder = {
	id: "0199a3a0-0000-7000-8000-0000000001ff",
	workspaceId: WORKSPACE,
	name: "Personal Assistant",
	handle: "personal-assistant",
	address: "personal-assistant",
	description: "Your guide to the workspace.",
	color: "sky",
	eyes: "pill",
	shape: "circle",
	model: "claude-sonnet",
	instructions: "",
	disabledTools: [],
	usesComputer: false,
	naturalBrowsing: false,
	createdBy: user,
	visibility: "personal",
	assistant: true,
	pinned: false,
	defaultProjectId: "0199a3a0-0000-7000-8000-0000000002ff",
	permissions: BOT_PERMISSIONS,
	createdAt: "2026-09-01T00:00:00.000Z",
};
const enabledModel = {
	providerId: "0199a3a0-0000-7000-8000-000000000201",
	providerName: "Anthropic",
	providerBuiltIn: "anthropic",
	modelId: "claude-sonnet",
	displayName: "Claude Sonnet",
	capabilities: ["tools", "vision"],
};

const API = import.meta.env.VITE_API_URL;

/** Where the workspace has got to: none yet, one with no model, or one with a model on. */
type Stage = "new" | "no-model" | "model";

function Preview({
	stage,
	providers,
	children,
}: {
	stage: Stage;
	providers?: readonly unknown[];
	children: ReactNode;
}) {
	const [queryClient] = useState(() => {
		const client = new QueryClient({
			defaultOptions: { queries: { retry: false, staleTime: Infinity } },
		});
		client.setQueryData(["workspaces"], stage === "new" ? [] : [workspace]);
		client.setQueryData(["workspace-standing", WORKSPACE], {
			role: "owner",
			permissions: testWorkspacePermissions("owner"),
		});
		client.setQueryData(["projects", WORKSPACE], []);
		client.setQueryData(["bots", WORKSPACE], [placeholder]);
		client.setQueryData(["models", WORKSPACE], {
			models: stage === "model" ? [enabledModel] : [],
		});
		if (providers) client.setQueryData(["model-providers", WORKSPACE], providers);
		return client;
	});
	useEffect(() => () => queryClient.clear(), [queryClient]);
	return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

const meta = preview.meta({
	title: "Views/WorkspaceSetup",
	component: WorkspaceSetup,
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	args: { session, workspace, onAddress: fn() },
});

/** The welcome before signing in shows a bot of every color. */
export const Welcome = meta.story({
	render: () => (
		<div className="h-screen">
			<SignIn onSignedIn={async () => {}} />
		</div>
	),
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Welcome to Sugabots" }),
		).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Continue with email" })).toBeInTheDocument();
	},
});

/** Naming the first workspace, which Continue waits on. With none to go back to, there is no Cancel. */
export const Workspace = meta.story({
	args: { workspace: undefined },
	render: (args) => (
		<Preview stage="new">
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Name your workspace" }),
		).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Continue" })).toBeDisabled();
		await expect(canvas.queryByRole("button", { name: "Cancel" })).toBeNull();
		await expect(canvas.getByLabelText("Workspace name")).toHaveAttribute(
			"placeholder",
			"e.g. Rowan's bots",
		);
	},
});

/** Naming another workspace, from a workspace already set up, which Cancel returns to. */
export const AnotherWorkspace = meta.story({
	args: { workspace: undefined, onCancel: fn() },
	render: (args) => (
		<Preview stage="model">
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	play: async ({ args, canvas, userEvent }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Name your workspace" }),
		).toBeInTheDocument();
		await expect(canvas.getByLabelText("Workspace name")).toHaveValue("");
		await expect(canvas.queryByRole("button", { name: "Back" })).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Cancel" }));
		await expect(args.onCancel).toHaveBeenCalled();
	},
});

/** Connecting a first provider, from the same picker as the Models settings. It cannot be skipped. */
export const Model = meta.story({
	render: (args) => (
		<Preview stage="no-model" providers={[]}>
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Connect a provider" }),
		).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Choose a provider" })).toBeEnabled();
		await expect(canvas.queryByRole("button", { name: "Skip for now" })).toBeNull();
	},
});

/** A failed provider request can be retried before choosing a provider. */
export const ProviderRetry = meta.story({
	render: (args) => (
		<Preview stage="no-model">
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	loaders: [() => ({ providers: Promise.withResolvers<void>() })],
	beforeEach({ msw, loaded }) {
		let failed = false;
		msw.use(
			http.get(`${API}/workspaces/:workspace/model-providers`, async () => {
				if (failed) return HttpResponse.json([]);
				await loaded.providers.promise;
				failed = true;
				return HttpResponse.json(
					{ _tag: "ServiceUnavailable", message: "Could not load providers" },
					{ status: 503 },
				);
			}),
		);
	},
	play: async ({ canvas, loaded, userEvent }) => {
		try {
			await expect(await canvas.findByText("Loading providers…")).toBeVisible();
			await expect(canvas.queryByRole("button", { name: "Choose a provider" })).toBeNull();
		} finally {
			loaded.providers.resolve();
		}
		await expect(await canvas.findByRole("alert")).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: "Try again" }));
		await expect(await canvas.findByRole("button", { name: "Choose a provider" })).toBeEnabled();
	},
});

/** Anthropic as it is once its key is in, with its model list fetched and nothing switched on. */
const anthropic = {
	id: "0199a3a0-0000-7000-8000-000000000201",
	workspaceId: WORKSPACE,
	builtIn: "anthropic",
	name: "Anthropic",
	baseUrl: "https://api.anthropic.com",
	apiFormat: "anthropic",
	active: true,
	status: "connected",
	hasApiKey: true,
	signedIn: false,
	customHeaders: [],
	lastTestError: null,
	connectedBy: null,
	signedInAs: null,
	createdAt: "2026-09-11T00:00:00.000Z",
	models: [
		["claude-3-5-haiku-20241022", "Claude 3.5 Haiku"],
		["claude-opus-4", "Claude Opus 4.1"],
		["claude-sonnet-4-20250514", "Claude Sonnet 4"],
	].map(([modelId, displayName], index) => ({
		id: `0199a3a0-0000-7000-8000-00000000030${index}`,
		modelId,
		displayName,
		capabilities: ["tools", "vision"],
		disabledCapabilities: [],
		contextLength: 200_000,
		enabled: false,
		source: "fetched",
	})),
};

/** Coming back part way: a provider already connected, and its models once it is picked, with nothing chosen for you. */
export const ChooseModel = meta.story({
	render: (args) => (
		<Preview stage="no-model" providers={[anthropic]}>
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	beforeEach: ({ msw }) => {
		const root = `${API}/workspaces/:workspace/model-providers`;
		msw.use(
			http.get(`${root}/models`, () => HttpResponse.json({ models: [], defaultModel: null })),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /^Anthropic/ }));
		await expect(
			await canvas.findByRole("heading", { name: "Choose a model" }),
		).toBeInTheDocument();
		const choices = canvas.getAllByRole("button", { pressed: false }).map((row) => row.textContent);
		await expect(choices).toEqual(["Claude 3.5 Haiku", "Claude Opus 4.1", "Claude Sonnet 4"]);
		await expect(canvas.getByRole("button", { name: "Continue" })).toBeDisabled();
		await userEvent.click(canvas.getByRole("button", { name: "Claude Sonnet 4" }));
		await expect(canvas.getByRole("button", { name: "Continue" })).toBeEnabled();
	},
});

/** Clear a filter, narrow a long OpenRouter list and choose a model by keyboard. */
export const FilterModels = meta.story({
	render: (args) => {
		const names = [
			["anthropic/claude-haiku-4.5", "Anthropic: Claude Haiku 4.5"],
			["anthropic/claude-haiku-5.5", "Anthropic: Claude Haiku 5.5"],
			["openai/gpt-4o", "OpenAI: GPT-4o"],
			["google/gemini-2.5-pro", "Google: Gemini 2.5 Pro"],
		];
		const models = Array.from({ length: 24 }, (_, index) => ({
			...anthropic.models[0],
			id: `0199a3a0-0000-7000-8000-0000000004${String(index).padStart(2, "0")}`,
			modelId: names[index]?.[0] ?? `model-${index + 1}`,
			displayName: names[index]?.[1] ?? `Model ${index + 1}`,
		}));
		const provider = { ...anthropic, name: "OpenRouter", builtIn: "openrouter", models };
		return (
			<Preview stage="no-model" providers={[provider]}>
				<div className="h-screen">
					<WorkspaceSetup {...args} />
				</div>
			</Preview>
		);
	},
	beforeEach: ChooseModel.input.beforeEach,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /^OpenRouter/ }));
		const filter = await canvas.findByRole("searchbox", { name: "Filter models" });
		await userEvent.type(filter, "none");
		await expect(canvas.getByText("No models match “none”")).toBeVisible();
		await userEvent.keyboard("{Escape}");
		await expect(filter).toHaveValue("");
		await userEvent.type(filter, "haiku");
		await userEvent.tab();
		await expect(canvas.getByRole("region", { name: "Models" })).toHaveFocus();
		await userEvent.keyboard("{Tab}{Enter}");
		await expect(canvas.getByRole("button", { name: /Haiku 4.5/, pressed: true })).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Continue" })).toBeEnabled();
	},
});

/** Coming back to a provider that was connected and then switched off: picking it switches it back on. */
export const ChooseDisabledProvider = meta.story({
	render: (args) => (
		<Preview stage="no-model" providers={[{ ...anthropic, active: false }]}>
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	beforeEach: ({ msw }) => {
		const root = `${API}/workspaces/:workspace/model-providers`;
		msw.use(
			http.get(`${root}/models`, () => HttpResponse.json({ models: [], defaultModel: null })),
			// Switching a provider on asks for the bots again, whose models it may set.
			http.get(`${API}/workspaces/:workspace/bots`, () => HttpResponse.json([placeholder])),
			http.patch(`${root}/:providerId`, async ({ request }) => {
				switchedOn =
					((await request.json()) as { changes: { active?: boolean } }).changes.active === true;
				return HttpResponse.json({ ...anthropic, active: true });
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		switchedOn = false;
		await userEvent.click(await canvas.findByRole("button", { name: /^Anthropic/ }));
		await expect(
			await canvas.findByRole("heading", { name: "Choose a model" }),
		).toBeInTheDocument();
		await expect(switchedOn).toBe(true);
	},
});
let switchedOn = false;

/** The first bot: its face as it is chosen, and a name. */
export const FirstBot = meta.story({
	render: (args) => (
		<Preview stage="model">
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	play: async ({ canvas, userEvent }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Make your first bot" }),
		).toBeInTheDocument();
		await userEvent.type(canvas.getByLabelText("Name"), "Chief");
		await expect(canvas.getByRole("button", { name: "Create bot" })).toBeEnabled();
	},
});

/** The first bot, a public one made beside the Personal Assistant, as the API gives it back. */
const chief = {
	...placeholder,
	id: "0199a3a0-0000-7000-8000-000000000101",
	name: "Chief",
	handle: "chief",
	description: null,
	color: "purple",
	eyes: "arc",
	visibility: "public",
	assistant: false,
	pinned: true,
	defaultProjectId: "0199a3a0-0000-7000-8000-000000000211",
};

/** Making the first bot, and the roster after it. */
function firstBotSaved({
	msw,
}: {
	msw: { use: (...handlers: ReturnType<typeof http.get>[]) => void };
}) {
	msw.use(
		http.post(`${API}/workspaces/:workspace/bots`, () => HttpResponse.json(chief, { status: 201 })),
		http.get(`${API}/workspaces/:workspace/bots`, () => HttpResponse.json([placeholder, chief])),
	);
}

/** Choose a name, color and eyes, then create the first bot. */
async function makeChief(
	canvas: ReturnType<typeof within>,
	userEvent: {
		click: (element: Element) => Promise<void>;
		type: (element: Element, text: string) => Promise<void>;
	},
) {
	await canvas.findByRole("heading", { name: "Make your first bot" });
	await userEvent.type(canvas.getByLabelText("Name"), "Chief");
	await userEvent.click(canvas.getByRole("radio", { name: "purple" }));
	await userEvent.click(canvas.getByRole("tab", { name: "Eyes" }));
	await userEvent.click(canvas.getByRole("radio", { name: "arc" }));
	await userEvent.click(canvas.getByRole("button", { name: "Create bot" }));
}

/** Members can review the addresses and the number of invitations before sending. */
export const Invites = meta.story({
	render: (args) => (
		<Preview stage="model">
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	beforeEach: firstBotSaved,
	play: async ({ canvas, userEvent }) => {
		await makeChief(canvas, userEvent);
		const emails = await canvas.findByLabelText("Email addresses");
		await expect(canvas.getByRole("status")).toHaveTextContent("Step 4 of 4");
		await expect(canvas.getByRole("button", { name: "Send invitations" })).toBeDisabled();
		const draft = "jay@nitric.io, mara@nitric.io";
		await userEvent.type(emails, draft);
		await userEvent.tab();
		await expect(emails).toHaveValue(draft);
		await expect(canvas.queryByRole("button", { name: /^Remove / })).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Add" }));
		await expect(emails).toHaveValue("");
		await expect(emails).toHaveFocus();
		await expect(canvas.getByRole("button", { name: "Remove jay@nitric.io" })).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Remove mara@nitric.io" })).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Send 2 invitations" })).toBeEnabled();
	},
});

/** Removing an address also removes its duplicate in a pasted list. Long addresses wrap on phones. */
export const InvitationsOnAPhone = meta.story({
	globals: { viewport: { value: "galaxys9", isRotated: false } },
	render: Invites.input.render,
	beforeEach: firstBotSaved,
	play: async ({ canvas, userEvent }) => {
		await makeChief(canvas, userEvent);
		const emails = await canvas.findByLabelText("Email addresses");
		const long = "customerexperienceoperations@international.example";
		await userEvent.type(emails, "jay@nitric.io{enter}");
		await userEvent.paste(`JAY@nitric.io, ${long}`);
		await expect(canvas.getByRole("button", { name: "Send 2 invitations" })).toBeEnabled();
		await userEvent.click(canvas.getByRole("button", { name: "Remove jay@nitric.io" }));
		await expect(emails).toHaveFocus();
		await expect(emails).toHaveValue(long);
		await userEvent.keyboard("{Enter}");
		await expect(canvas.getByRole("button", { name: "Send 1 invitation" })).toBeEnabled();
		const main = canvas.getByRole("main");
		await expect(main.scrollWidth).toBeLessThanOrEqual(main.clientWidth);
		await userEvent.tab();
		await expect(canvas.getByRole("button", { name: `Remove ${long}` })).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(emails).toHaveFocus();
		await expect(canvas.getByRole("button", { name: "Send invitations" })).toBeDisabled();
	},
});

/** The first bot's greeting and the way into its chat. */
export const Ready = meta.story({
	render: (args) => (
		<Preview stage="model">
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	beforeEach: firstBotSaved,
	play: async ({ canvas, userEvent }) => {
		await makeChief(canvas, userEvent);
		await userEvent.click(await canvas.findByRole("button", { name: "Skip for now" }));
		await expect(
			await canvas.findByRole("heading", { name: "Chief is ready" }),
		).toBeInTheDocument();
		await expect(canvas.getByText(/help me work out what I'm for/i)).toBeInTheDocument();
		await expect(canvas.queryByText("Step 4 of 4")).toBeNull();
		await expect(canvas.getByRole("button", { name: "Start talking" })).toBeEnabled();
	},
});

/** On a phone: the first bot's pickers stack each label above its row. */
export const FirstBotOnAPhone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: (args) => (
		<Preview stage="model">
			<div className="h-screen">
				<WorkspaceSetup {...args} />
			</div>
		</Preview>
	),
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { name: "Make your first bot" }),
		).toBeInTheDocument();
		await expect(canvas.getByRole("tab", { name: "Eyes" })).toBeInTheDocument();
	},
});
