import type { ProjectBotConnector } from "@sugabots/contracts";
import type { TestConnector } from "@sugabots/contracts/testing";
import { HttpResponse, http } from "msw";
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { accountManager, growthDesk, revenue } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	connectorHandlers,
	StoryApp,
	storyProjects,
} from "../story-app.test-support.tsx";
import { storyConnector } from "./connector-story.test-support.ts";

/*
 * A project's connectors, as its Connectors page shows them: each service its bots
 * can reach, with Allow, Ask or Off for what they may do there and what needs
 * attention; and the Add connector page's steps. A connector opened is
 * `Views/Connector`.
 */

const API = import.meta.env.VITE_API_URL as string;
const projectPath = `/nitric/projects/${revenue.slug}/connectors`;

/** One in each state the design draws: allowed, asking, off, failing its test, and not yet signed in. */
const connectors: TestConnector[] = [
	storyConnector("0801", {
		name: "Linear",
		handle: "linear",
		url: "https://mcp.linear.app/mcp",
		auth: "oauth",
		secretHeader: null,
		hasSecret: false,
		signedInAs: {
			id: "0199a3a0-0000-7000-8000-000000000009",
			name: "Rowan Alexandria Ellis",
			email: "rowan@example.com",
			image: null,
		},
	}),
	{
		...storyConnector("0807", {
			name: "GitHub",
			handle: "github",
			url: "https://api.githubcopilot.com/mcp/",
		}),
		tools: [
			{
				name: "search_code",
				description: "Search code",
				readOnly: true,
				destructive: false,
				access: "allow",
			},
			{
				name: "get_file",
				description: "Read a file",
				readOnly: true,
				destructive: false,
				access: "allow",
			},
			{
				name: "create_pull_request",
				description: "Open a pull request",
				readOnly: false,
				destructive: false,
				access: "ask",
			},
			{
				name: "delete_branch",
				description: "Delete a branch",
				readOnly: false,
				destructive: true,
				access: "off",
			},
		],
	},
	storyConnector("0802", {
		name: "Sentry",
		handle: "sentry",
		url: "https://mcp.sentry.dev/mcp",
		access: "ask",
		tools: [
			{ name: "search_issues", description: "Find errors", readOnly: true, destructive: false },
		],
	}),
	storyConnector("0803", {
		name: "Team wiki",
		handle: "wiki",
		url: "https://wiki.example.com/mcp",
		access: "off",
		tools: [
			{ name: "search_pages", description: "Search pages", readOnly: true, destructive: null },
		],
	}),
	storyConnector("0804", {
		name: "Stripe",
		handle: "stripe",
		url: "https://mcp.stripe.com",
		status: "error",
		lastTestError:
			"The server didn't accept the access token or secret. Check that it hasn't expired and was copied in full (HTTP 401)",
	}),
	storyConnector("0805", {
		name: "Notion",
		handle: "notion",
		url: "https://mcp.notion.com/mcp",
		kind: "mcp",
		auth: "oauth",
		signedIn: false,
		secretHeader: null,
		hasSecret: false,
		appSettingsUrl: null,
		status: "missing_key",
		tools: [],
	}),
	storyConnector("0806", {
		name: "Asana",
		handle: "asana",
		url: "https://mcp.asana.com/sse",
		auth: "oauth",
		signedIn: false,
		signInExpired: true,
		secretHeader: null,
		hasSecret: false,
	}),
];

const meta = preview.meta({
	title: "Views/Connectors",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...connectorHandlers(connectors), ...appHandlers());
	},
	render: () => <StoryApp path={projectPath} />,
});

export const ListLoadError = meta.story({
	parameters: {
		docs: { description: { story: "Retry loading connectors after the server did not answer." } },
	},
	beforeEach({ msw }) {
		let requests = 0;
		msw.use(
			http.get(`${API}/projects/:projectId/connectors`, () => {
				requests += 1;
				return requests <= 2 ? HttpResponse.error() : HttpResponse.json([]);
			}),
		);
	},
	play: async ({ canvas }) => {
		const retry = await canvas.findByRole("button", { name: "Try again" });
		await expect(canvas.getByRole("alert")).toHaveTextContent("Couldn't load connectors");
		await userEvent.click(retry);
		await waitFor(async () =>
			expect(await canvas.findByText(`No connectors for ${revenue.name} yet`)).toBeVisible(),
		);
	},
});

/**
 * Each connector with what its tools are set to, one set tool by tool with no
 * one setting chosen, the one that failed its check, the one waiting on a
 * sign-in, and the one whose sign-in expired.
 */
export const States = meta.story({
	play: async ({ canvas }) => {
		const github = await canvas.findByRole("listitem", { name: "GitHub" });
		await expect(
			within(github).getByText("Custom: 2 allowed, 1 ask first, 1 off"),
		).toBeInTheDocument();
		// What its tools may do is said, and set inside the connector, not here.
		await expect(within(github).queryByRole("button")).toBeNull();
		const linear = canvas.getByRole("listitem", { name: "Linear" });
		await expect(within(linear).getByText("Every tool runs without asking")).toBeInTheDocument();
		await expect(
			within(linear).getByText("Signed in as Rowan Alexandria Ellis"),
		).toBeInTheDocument();
		await expect(
			within(canvas.getByRole("listitem", { name: "Sentry" })).getByText("Every tool asks first"),
		).toBeInTheDocument();
		const wiki = within(canvas.getByRole("listitem", { name: "Team wiki" }));
		await expect(wiki.getByText("Off for every bot")).toBeVisible();
		await expect(wiki.queryByText("On")).toBeNull();
		await expect(
			within(canvas.getByRole("listitem", { name: "Stripe" })).getByRole("button", { name: "Fix" }),
		).toBeInTheDocument();
		await expect(
			within(canvas.getByRole("listitem", { name: "Notion" })).getByRole("button", {
				name: "Sign in",
			}),
		).toBeInTheDocument();
		const asana = canvas.getByRole("listitem", { name: "Asana" });
		await expect(within(asana).getByText(/^Sign-in expired/)).toBeInTheDocument();
		await expect(within(asana).getByRole("button", { name: "Sign in again" })).toBeInTheDocument();
		await expect(canvas.getByRole("link", { name: "Add connector" })).toBeInTheDocument();
	},
});

/** Adding one: the apps not yet connected, searchable, and any other server by its address. */
export const AddConnector = meta.story({
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("link", { name: "Add connector" }));
		const picker = await screen.findByRole("region", { name: "Add connector" });
		const trail = within(picker).getByRole("navigation", { name: "Breadcrumb" });
		const parent = within(trail).getByRole("link", { name: "Connectors" });
		const current = within(trail).getByText("Add connector");
		await expect(current).toHaveAttribute("aria-current", "page");
		await expect(within(trail).queryByRole("heading")).toBeNull();
		await expect(
			within(picker).getByRole("heading", { level: 1, name: "Add connector" }),
		).toBeVisible();
		await expect(parent).not.toHaveAttribute("aria-current");
		for (const property of ["fontSize", "fontWeight", "letterSpacing", "lineHeight"] as const) {
			await expect(getComputedStyle(parent)[property]).toBe(getComputedStyle(current)[property]);
		}
		await expect(await within(picker).findByRole("button", { name: /^Jira/ })).toBeInTheDocument();
		await expect(within(picker).queryByRole("button", { name: /^Linear/ })).toBeNull();
		await expect(
			within(picker).getByRole("button", { name: /Connect by URL/ }),
		).toBeInTheDocument();
	},
});

/** An app chosen: what it reaches, and Connect, which signs in next. */
export const AddingAnApp = meta.story({
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("link", { name: "Add connector" }));
		const list = await screen.findByRole("region", { name: "Add connector" });
		await userEvent.click(await within(list).findByRole("button", { name: /^Jira/ }));
		const step = await screen.findByRole("region", { name: "Jira" });
		await expect(within(step).getByRole("button", { name: /Connect Jira/ })).toBeInTheDocument();
		// Whose bots will use the member's account.
		await expect(
			within(step).getByText(
				`${revenue.name}'s bots will use Jira with the account you sign in with.`,
			),
		).toBeVisible();
	},
});

/** GitHub chosen: the project gets an app of its own, made on GitHub for the organization named or the member. */
export const AddingGitHub = meta.story({
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("link", { name: "Add connector" }));
		const list = await screen.findByRole("region", { name: "Add connector" });
		await expect(within(list).queryByText("Code")).toBeNull();
		await userEvent.type(
			await within(list).findByRole("searchbox", { name: "Filter connectors" }),
			"pull",
		);
		const github = within(list).getByRole("button", { name: /^GitHub/ });
		// A pointer click can activate a button without moving focus from the filter.
		github.click();
		const step = await screen.findByRole("region", { name: "GitHub" });
		await expect(within(step).getByRole("button", { name: "Add connector" })).toHaveFocus();
		await expect(within(step).getByLabelText("Organization")).toHaveValue("");
		await expect(within(step).getByRole("button", { name: "Make on GitHub" })).toBeEnabled();
		await userEvent.click(within(step).getByRole("button", { name: "Add connector" }));
		await expect(github).toHaveFocus();
		await expect(within(list).getByRole("searchbox", { name: "Filter connectors" })).toHaveValue(
			"pull",
		);
	},
});

/** Any other MCP server: its name, address, an access token by default, and Test beside Add. */
export const AddingByUrl = meta.story({
	play: async ({ canvas }) => {
		const step = await openConnectByUrl(canvas);
		await expect(within(step).getByLabelText("Access token")).toBeInTheDocument();
		await expect(within(step).getByRole("button", { name: "Test" })).toBeDisabled();
		await expect(within(step).getByRole("button", { name: "Add" })).toBeDisabled();
	},
});

/** Signing in with a custom header: a header name and a secret sent exactly as typed. */
export const AddingByUrlWithHeader = meta.story({
	play: async ({ canvas }) => {
		const step = await openConnectByUrl(canvas);
		await userEvent.click(within(step).getByRole("radio", { name: "Header" }));
		await expect(within(step).getByLabelText("Header name")).toBeInTheDocument();
		await expect(within(step).queryByLabelText("Access token")).toBeNull();
	},
});

/** An HTTP endpoint: its base address, and a token, a header or neither; nothing to test before adding. */
export const AddingAnHttpEndpoint = meta.story({
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("link", { name: "Add connector" }));
		const list = await screen.findByRole("region", { name: "Add connector" });
		await userEvent.click(await within(list).findByRole("button", { name: /HTTP endpoint/ }));
		const step = await screen.findByRole("region", { name: "HTTP endpoint" });
		await expect(within(step).getByLabelText("Access token")).toBeInTheDocument();
		await expect(within(step).queryByRole("radio", { name: "Sign in" })).toBeNull();
		await expect(within(step).queryByRole("button", { name: "Test" })).toBeNull();
	},
});

async function openConnectByUrl(canvas: ReturnType<typeof within>) {
	await userEvent.click(await canvas.findByRole("link", { name: "Add connector" }));
	const list = await screen.findByRole("region", { name: "Add connector" });
	await userEvent.click(await within(list).findByRole("button", { name: /Connect by URL/ }));
	return screen.findByRole("region", { name: "Connect by URL" });
}

/** None yet: what a connector is, and Add connector. */
export const Empty = meta.story({
	beforeEach({ msw }) {
		msw.use(http.get(`${API}/projects/:projectId/connectors`, () => HttpResponse.json([])));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText(`No connectors for ${revenue.name} yet`)).toBeVisible();
		await expect(canvas.getByRole("link", { name: "Add connector" })).toBeVisible();
		await expect(canvas.queryByRole("link", { name: /Open tools$/ })).toBeNull();
	},
});

/** The story projects as an editor sees them, managing neither them nor their connectors. */
const editorProjects = storyProjects.map((project) => ({
	...project,
	permissions: {
		...project.permissions,
		rename: false,
		manageMembers: false,
		manageBotConnectors: false,
		resources: {
			...project.permissions.resources,
			manageConnectors: false,
			manageComputer: false,
		},
	},
}));

/** An editor, who may not manage the project's connectors: each one's access stated, nothing to change. */
export const Editor = meta.story({
	beforeEach({ msw }) {
		msw.use(
			// Before the defaults, whose own answer here is no connectors.
			...connectorHandlers(connectors),
			...appHandlers({ role: "editor", projects: editorProjects }),
		);
	},
	play: async ({ canvas }) => {
		const linear = await canvas.findByRole("listitem", { name: "Linear" });
		await expect(within(linear).queryByRole("radio", { name: "Allow" })).toBeNull();
		await expect(canvas.queryByRole("link", { name: "Add connector" })).toBeNull();
	},
});

/** The same for an editor: who to ask for a connector, and nothing to add. */
export const OwnEmptyBesideBotsOwnForAnEditor = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/connectors`, () => HttpResponse.json([])),
			...botConnectorHandlers(botsOwn),
			...appHandlers({ role: "editor", projects: editorProjects }),
		);
	},
	play: async ({ canvas }) => {
		const own = await canvas.findByRole("region", { name: `${revenue.name}'s own` });
		await expect(
			within(own).getByText(`Ask someone who manages ${revenue.name} to add one.`),
		).toBeVisible();
		await expect(within(own).queryByRole("link", { name: "Add connector" })).toBeNull();
		await expect(within(own).queryByRole("button", { name: "Add connector" })).toBeNull();
	},
});

/** On a phone: each row says what its tools are set to, and opens to change them. */
export const Phone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ canvas }) => {
		const github = await canvas.findByRole("listitem", { name: "GitHub" });
		await waitFor(() =>
			expect(within(github).getByText("Custom: 2 allowed, 1 ask first, 1 off")).toBeVisible(),
		);
		await expect(within(github).queryByRole("button", { name: /all tools/ })).toBeNull();
	},
});

/** Revenue's bots' own connectors: one on here, one off, and one whose address changed since it was turned on. */
const botsOwn: ProjectBotConnector[] = [
	{
		id: "0199a3a0-0000-7000-8000-000000000901",
		name: "Notion",
		kind: "mcp",
		url: "https://mcp.notion.com/mcp",
		addressRevision: 1,
		botId: growthDesk.id,
		on: true,
		addressChanged: false,
	},
	{
		id: "0199a3a0-0000-7000-8000-000000000902",
		name: "Billing API",
		kind: "http",
		url: "https://billing.example.com/v1",
		addressRevision: 1,
		botId: growthDesk.id,
		on: false,
		addressChanged: false,
	},
	{
		id: "0199a3a0-0000-7000-8000-000000000903",
		name: "CRM",
		kind: "http",
		url: "https://crm.example.com/api",
		addressRevision: 3,
		botId: accountManager.id,
		on: false,
		addressChanged: true,
	},
];

/**
 * The project's bots' own connectors. A Manager who administers the
 * workspace can enable them. Each bot's row says how many are on and opens
 * to list them, each with where it sends data and a switch, which says what
 * it does to a keyboard's focus as to a pointer.
 */
export const BotsOwnConnectors = meta.story({
	beforeEach({ msw }) {
		msw.use(...botConnectorHandlers(botsOwn));
	},
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Growth Desk/ }));
		await expect(canvas.getByText("1 of 2 on here")).toBeInTheDocument();
		const billing = await canvas.findByRole("switch", { name: "Growth Desk's Billing API" });
		await expect(billing).toHaveAttribute("aria-checked", "false");
		await expect(billing).toHaveAccessibleDescription(
			"Sends data to https://billing.example.com/v1",
		);
		billing.focus();
		await waitFor(async () =>
			expect(await screen.findByText("Let Growth Desk use Billing API in Revenue")).toBeVisible(),
		);
		await userEvent.click(billing);
		await expect(
			await canvas.findByRole("switch", { name: "Growth Desk's Billing API", checked: true }),
		).toBeInTheDocument();
	},
});

/** A Manager without workspace administration can edit project connectors but not a bot's own. */
export const ManagerWithoutWorkspaceAdmin = meta.story({
	beforeEach({ msw }) {
		const projects = storyProjects.map((project) => ({
			...project,
			permissions: { ...project.permissions, manageBotConnectors: false },
		}));
		msw.use(...botConnectorHandlers(botsOwn), ...appHandlers({ role: "editor", projects }));
	},
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Growth Desk/ }));
		await expect(await canvas.findByText("Notion")).toBeVisible();
		await expect(canvas.getByText("Billing API")).toBeVisible();
		await expect(canvas.queryByRole("switch")).toBeNull();
		await expect(canvas.getByRole("link", { name: "Add connector" })).toBeVisible();
		await expect(canvas.getByText(/mcp\.notion\.com/)).toBeVisible();
	},
});

/**
 * None of the project's own beside its bots' own: a row under its own heading
 * with Add connector, not the empty state that says the page has none.
 */
export const OwnEmptyBesideBotsOwn = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/connectors`, () => HttpResponse.json([])),
			...botConnectorHandlers(botsOwn),
		);
	},
	play: async ({ canvas }) => {
		const own = await canvas.findByRole("region", { name: `${revenue.name}'s own` });
		await expect(within(own).getByText("No connectors yet")).toBeVisible();
		await expect(
			within(own).getByText(`Let ${revenue.name}'s bots use GitHub, Linear, Notion and more.`),
		).toBeVisible();
		await expect(canvas.getByRole("link", { name: "Add connector" })).toBeVisible();
		const botsOwn = await canvas.findByRole("region", { name: "Its bots' own" });
		await expect(within(botsOwn).getByRole("button", { name: /Growth Desk/ })).toBeVisible();
	},
});

/**
 * A bot's connector whose address changed after the page showed it: turning
 * it on is refused, and its row says where it sends data now, from the list
 * read again.
 */
export const BotsOwnConnectorRefused = meta.story({
	beforeEach({ msw }) {
		const moved = botsOwn.map((row) =>
			row.name === "Billing API"
				? { ...row, url: "https://billing-v2.example.com/v1", addressRevision: 2 }
				: row,
		);
		msw.use(...botConnectorHandlers(moved, botsOwn));
	},
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Growth Desk/ }));
		const billing = await canvas.findByRole("switch", { name: "Growth Desk's Billing API" });
		await userEvent.click(billing);
		await waitFor(() =>
			expect(
				canvas.getByRole("switch", { name: "Growth Desk's Billing API", checked: false }),
			).toHaveAccessibleDescription(
				"Its address is now https://billing-v2.example.com/v1. Check it, then turn it on again",
			),
		);
		await expect(
			canvas.getByRole("switch", { name: "Growth Desk's Notion" }),
		).toHaveAccessibleDescription("Sends data to https://mcp.notion.com/mcp");
	},
});

/**
 * The bots' own connectors endpoints over `rows`, as the server holds them.
 * The first read answers `firstShown` instead, if given, as the page saw them
 * before an address changed. Turning one on for an address revision it no
 * longer has is refused, as the server refuses it.
 */
function botConnectorHandlers(
	rows: readonly ProjectBotConnector[],
	firstShown?: readonly ProjectBotConnector[],
) {
	let current = rows;
	let shown = firstShown;
	return [
		http.get(`${API}/projects/:projectId/bot-connectors`, () => {
			const answer = shown ?? current;
			shown = undefined;
			return HttpResponse.json(answer);
		}),
		http.put(
			`${API}/projects/:projectId/bot-connectors/:connectorId`,
			async ({ params, request }) => {
				const { on, addressRevision } = (await request.json()) as {
					on: boolean;
					addressRevision: number;
				};
				const row = current.find((one) => one.id === params.connectorId);
				if (row && row.addressRevision !== addressRevision) {
					const refusal =
						"This connector's address changed since you opened this page. Check where it sends data now, then turn it on again.";
					return HttpResponse.json(
						{
							_tag: "Conflict",
							message: refusal,
							error: { _tag: "ConnectorAddressChanged", userMessage: refusal, isRetryable: false },
						},
						{ status: 409 },
					);
				}
				current = current.map((one) =>
					one.id === params.connectorId ? { ...one, on, addressChanged: false } : one,
				);
				return HttpResponse.json(current.find((one) => one.id === params.connectorId));
			},
		),
	];
}

const addressChangedRefusal = "This connector's address changed since you opened this page.";

/**
 * A refusal whose reload of the list then fails: the rows shown stay, with
 * why turning it on failed.
 */
export const BotsOwnConnectorReloadFailed = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/bot-connectors`, () => HttpResponse.json(botsOwn)),
			http.put(`${API}/projects/:projectId/bot-connectors/:connectorId`, () =>
				HttpResponse.json(
					{
						_tag: "Conflict",
						message: addressChangedRefusal,
						error: {
							_tag: "ConnectorAddressChanged",
							userMessage: addressChangedRefusal,
							isRetryable: false,
						},
					},
					{ status: 409 },
				),
			),
		);
	},
	play: async ({ canvas, msw }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Growth Desk/ }));
		const billing = await canvas.findByRole("switch", { name: "Growth Desk's Billing API" });
		let failedReads = 0;
		msw.use(
			http.get(`${API}/projects/:projectId/bot-connectors`, () => {
				failedReads += 1;
				return HttpResponse.json(
					{ _tag: "InternalServerError", message: "Something went wrong on our side" },
					{ status: 500 },
				);
			}),
		);
		await userEvent.click(billing);
		// A server failure is asked once more before the query gives up.
		await waitFor(() => expect(failedReads).toBeGreaterThanOrEqual(2), { timeout: 5000 });
		await expect(
			canvas.getByRole("switch", { name: "Growth Desk's Billing API" }),
		).toHaveAccessibleDescription(addressChangedRefusal);
		await waitFor(() =>
			expect(canvas.getByRole("switch", { name: "Growth Desk's Notion" })).toBeVisible(),
		);
		await expect(canvas.queryByRole("alert")).toBeNull();
	},
});

/**
 * A bot's connector whose address changed since it was turned on, which
 * turned it off, to someone who can turn it on again.
 */
export const BotsOwnConnectorMoved = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/bot-connectors`, () => HttpResponse.json(botsOwn)),
		);
	},
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Account Manager/ }));
		await expect(
			await canvas.findByText(
				"Its address changed to https://crm.example.com/api. Turn it on to use the new address",
			),
		).toBeInTheDocument();
	},
});

/**
 * To a member who neither manages the project nor sees the bots' own
 * connectors: whether each is on, without where it sends data, and who can
 * turn them on.
 */
export const BotsOwnConnectorsWithoutAddresses = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/bot-connectors`, () =>
				HttpResponse.json(botsOwn.map((row) => ({ ...row, url: null }))),
			),
			...appHandlers({ role: "editor", projects: editorProjects }),
		);
	},
	play: async ({ canvas }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /Account Manager/ }));
		await expect(await canvas.findByText("Its address changed")).toBeInTheDocument();
		await expect(canvas.queryByText(/crm\.example\.com/)).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: /Growth Desk/ }));
		await expect(await canvas.findByText("On")).toBeVisible();
		await expect(canvas.getAllByText("Off")).toHaveLength(2);
		await expect(canvas.queryByRole("switch")).toBeNull();
	},
});

/** The project's bots could not be read: why is said where their connectors would be. */
export const BotsOwnConnectorsFailed = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/bot-connectors`, () => HttpResponse.json(botsOwn)),
			http.get(`${API}/projects/:projectId/bots`, () =>
				HttpResponse.json(
					{ _tag: "InternalServerError", message: "Something went wrong on our side" },
					{ status: 500 },
				),
			),
		);
	},
	play: async ({ canvas }) => {
		// A server failure is asked once more before it is shown.
		await expect(
			await canvas.findByText("Something went wrong on our side", {}, { timeout: 5000 }),
		).toBeVisible();
	},
});

const serverFailure = { _tag: "InternalServerError", message: "Something went wrong on our side" };

/**
 * None of the project's own, and its bots' own couldn't be loaded: the empty row
 * stays, with why the rest is missing, even while they are asked for again.
 */
export const OwnEmptyAndBotsOwnFailed = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${API}/projects/:projectId/connectors`, () => HttpResponse.json([])),
			http.get(`${API}/projects/:projectId/bot-connectors`, () =>
				HttpResponse.json(serverFailure, { status: 500 }),
			),
		);
	},
	play: async ({ canvas, msw }) => {
		// A server failure is asked once more before it is shown.
		await expect(
			await canvas.findByText(serverFailure.message, {}, { timeout: 5000 }),
		).toBeVisible();
		const own = canvas.getByRole("region", { name: `${revenue.name}'s own` });
		await expect(within(own).getByText("No connectors yet")).toBeVisible();

		// Asked for again, as on coming back to the tab, and held until the row is looked at.
		const askingAgain = Promise.withResolvers<void>();
		let askedAgain = false;
		msw.use(
			http.get(`${API}/projects/:projectId/bot-connectors`, async () => {
				askedAgain = true;
				await askingAgain.promise;
				return HttpResponse.json(serverFailure, { status: 500 });
			}),
		);
		window.dispatchEvent(new Event("visibilitychange"));
		await waitFor(() => expect(askedAgain).toBe(true));
		const ownWhileAsked = canvas.getByRole("region", { name: `${revenue.name}'s own` });
		await expect(within(ownWhileAsked).getByText("No connectors yet")).toBeVisible();
		askingAgain.resolve();
	},
});
