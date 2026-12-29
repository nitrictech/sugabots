import type {
	Automation,
	AutomationTriggerInput,
	AutomationUpdate,
	Bot,
	DirectChatAccess,
	ProjectChatList,
} from "@sugabots/contracts";
import { automationTriggers, type TestAutomationTrigger } from "@sugabots/contracts/testing";
import { delay, HttpResponse, http } from "msw";
// A menu is portalled to the body, so reaching it means `screen` rather than the story's canvas.
import { expect, screen, userEvent, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import {
	accountManager,
	engineering,
	growthDesk,
	linearHandler,
	oncall,
	storyBots,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	StoryApp,
	storyChatDetails,
	storyWorkspace,
} from "../story-app.test-support.tsx";

/*
 * Making and changing automations on a bot's Automations page: one set up in the
 * panel beside its feed, or one being made beside the list. On a phone
 * the automation covers the list, with the way back to it.
 */

const API = import.meta.env.VITE_API_URL as string;
const PHONE = { viewport: { value: "iphone12", isRotated: false } };
/** An automation being made beside Growth Desk's automations. */
const newInRevenue = `/${storyWorkspace.slug}/bots/${growthDesk.handle}/automations/new`;
const inEngineering = `/${storyWorkspace.slug}/projects/${engineering.slug}/automations`;

/** An automation in the workspace list that is a bot's own, as these stories show. */
type BotsAutomation = { automation: Automation; bot: Bot };

function placed(
	n: number,
	name: string,
	bot: Bot & { defaultProjectId: string },
	trigger: TestAutomationTrigger | readonly TestAutomationTrigger[],
	fields: Partial<Pick<Automation, "state">> = {},
): BotsAutomation {
	const id = `0199a3a0-0000-7000-8000-0000000002${String(n).padStart(2, "0")}`;
	return {
		automation: {
			id,
			workspaceId: storyWorkspace.id,
			projectId: bot.defaultProjectId,
			targetBotId: null,
			name,
			instructions: `${name}: look over what changed and post a short summary.`,
			triggers: automationTriggers(id, ...[trigger].flat()),
			state: "enabled",
			createdById: null,
			pausedAfterFailures: false,
			createdAt: "2026-09-01T00:00:00.000Z",
			updatedAt: "2026-09-01T00:00:00.000Z",
			...fields,
		},
		bot,
	};
}

const scheduled = (expression: string, timezone = "UTC"): TestAutomationTrigger => ({
	kind: "routine",
	schedule: { repeat: "cron", expression },
	timezone,
	nextScheduledAt: null,
});

const overnight = placed(1, "Overnight outbound", growthDesk, scheduled("0 6 * * *"));
const morningBrief = placed(2, "Morning brief", growthDesk, scheduled("0 8 * * 1-5"));
const churnReport = placed(3, "Weekly churn report", accountManager, scheduled("0 9 * * 1,3,5"), {
	state: "paused",
});
const incidentIntake = placed(4, "Incident intake", oncall, {
	kind: "webhook",
	secretStatus: "set",
	deliveryIdHeader: null,
	auth: { kind: "hmac", header: "X-Signature", algorithm: "sha256", encoding: "hex" },
});
const slackMentions = placed(6, "Slack mentions", accountManager, {
	kind: "webhook",
	secretStatus: "set",
	deliveryIdHeader: null,
	auth: { kind: "slack" },
});
const signups = placed(7, "New signup triage", linearHandler, {
	kind: "webhook",
	secretStatus: "set",
	deliveryIdHeader: null,
	auth: { kind: "basic", username: "sugabots" },
});
const deployCheck = placed(19, "Deploy check", oncall, {
	kind: "webhook",
	secretStatus: "legacy",
	auth: { kind: "bearer" },
});
const standups = placed(8, "Standup notes", oncall, {
	kind: "routine",
	schedule: {
		repeat: "weekly",
		every: 1,
		days: ["mon", "wed", "fri"],
		times: [9 * 60, 13 * 60, 17 * 60],
		startsOn: "2026-09-01",
	},
	timezone: "UTC",
	nextScheduledAt: null,
});
const quarterClose = placed(9, "Quarter close", accountManager, {
	kind: "routine",
	schedule: {
		repeat: "monthly",
		every: 3,
		dayOfMonth: "last",
		times: [10 * 60],
		startsOn: "2026-09-01",
	},
	timezone: "UTC",
	nextScheduledAt: null,
});
const releaseWatch = placed(11, "Release watch", oncall, [
	scheduled("0 9 * * 1-5", "Australia/Sydney"),
	scheduled("0 17 * * 5", "America/Los_Angeles"),
	{ kind: "webhook", secretStatus: "set", deliveryIdHeader: null, auth: { kind: "bearer" } },
]);
const GITHUB_CONNECTOR_ID = "0199b0f2-6a4e-7c1d-9a52-3c5e1f2d4b6a";
const pullRequestReviews = placed(10, "Pull request reviews", oncall, {
	kind: "github",
	connectorId: GITHUB_CONNECTOR_ID,
	repository: "acme/web",
	events: ["pull_request_opened", "pull_request_review"],
});
const PREVIOUS_GITHUB_CONNECTOR_ID = "0199b0f2-6a4e-7c1d-9a52-3c5e1f2d4b6b";
const migratedRepository = placed(12, "Review web changes", oncall, {
	kind: "github",
	connectorId: PREVIOUS_GITHUB_CONNECTOR_ID,
	repository: "acme/web",
	events: ["pull_request_review"],
});

function migratedRepositoryAnswers() {
	const item = { ...migratedRepository };
	return [
		...automationsAnswer([item]),
		http.put(
			`${API}/projects/:projectId/automations/${item.automation.id}/triggers/:triggerId`,
			async ({ request }) => {
				const { trigger } = (await request.json()) as { trigger: AutomationTriggerInput };
				if (trigger.kind !== "github") return HttpResponse.json({}, { status: 400 });
				item.automation = {
					...item.automation,
					triggers: automationTriggers(item.automation.id, trigger),
				};
				return HttpResponse.json({ automation: item.automation, secrets: [] });
			},
		),
	];
}

/** Each project's GitHub app, installed on `acme`, working on `acme/web` and `acme/infra`. */
const projectRepositories = [
	http.get(`${API}/projects/:projectId/connectors`, ({ params }) =>
		HttpResponse.json([
			{
				id: GITHUB_CONNECTOR_ID,
				workspaceId: engineering.workspaceId,
				projectId: params.projectId,
				name: "GitHub",
				handle: "github",
				kind: "github",
				url: "https://github.com/acme",
				auth: "header",
				signedIn: true,
				signInExpired: false,
				secretHeader: null,
				hasSecret: false,
				appSettingsUrl:
					"https://github.com/organizations/acme/settings/apps/sugabots-engineering-4b6a",
				status: "connected",
				toolCounts: { allow: 5, ask: 2, off: 0 },
				lastTestError: null,
				connectedBy: {
					id: "0199a3a0-0000-7000-8000-0000000000c3",
					name: "Sam Rivera",
					email: "sam.rivera@example.com",
					image: null,
				},
				signedInAs: null,
				createdAt: "2026-10-05T09:30:00.000Z",
			},
		]),
	),
	http.get(`${API}/projects/:projectId/connectors/:connectorId/repositories`, () =>
		HttpResponse.json({
			account: "acme",
			repositories: ["acme/web", "acme/infra"].map((repository) => ({
				repository,
				addedByName: "Sam Rivera",
			})),
		}),
	),
];

const everyAutomation = [
	overnight,
	morningBrief,
	churnReport,
	incidentIntake,
	slackMentions,
	signups,
	standups,
	quarterClose,
];

/** The id of `one`'s feed, where its runs post. */
const feedId = (one: BotsAutomation) =>
	`${one.automation.id.slice(0, -4)}f${one.automation.id.slice(-3)}`;

/**
 * `items` as their bots' automations, each with its feed: each bot's
 * automations, and each feed, empty.
 */
function automationsAnswer(items: BotsAutomation[]) {
	return [
		http.get(`${API}/projects/:projectId/automations`, ({ params }) =>
			HttpResponse.json(
				items
					.map(({ automation }) => automation)
					.filter((automation) => automation.projectId === params.projectId),
			),
		),
		http.get(`${API}/projects/:projectId/chats`, ({ params }) =>
			HttpResponse.json({
				chats: [],
				runs: [],
				automations: items
					.filter((item) => item.bot.defaultProjectId === params.projectId)
					.map(({ automation, bot }) => ({
						automation: {
							id: automation.id,
							name: automation.name,
							state: automation.state,
							pausedAfterFailures: false,
						},
						bot,
						chat: {
							kind: "automation_feed" as const,
							id: feedId({ automation, bot }),
							workspaceId: storyWorkspace.id,
							title: automation.name,
							createdAt: automation.createdAt,
							updatedAt: automation.updatedAt,
							projectId: automation.projectId,
							botId: bot.id,
							automationId: automation.id,
						},
						mentionsYou: false,
						status: { failing: false, latestRun: null },
					})),
			} satisfies ProjectChatList),
		),
		http.get(`${API}/chats/:chatId`, ({ params }) => {
			const one = items.find((item) => feedId(item) === params.chatId);
			if (!one) return HttpResponse.json({ message: "No such chat" }, { status: 404 });
			const details = storyChatDetails(one.bot);
			return HttpResponse.json({
				...details,
				chat: {
					...details.chat,
					id: feedId(one),
					rootChatId: feedId(one),
					kind: "automation_feed",
					title: one.automation.name,
				},
				automation: {
					id: one.automation.id,
					projectId: one.automation.projectId,
					state: one.automation.state,
					failed: false,
					pausedAfterFailures: false,
				},
			});
		}),
		http.get(`${API}/chats/:chatId/messages`, () =>
			HttpResponse.json({ items: [], nextCursor: null }),
		),
	];
}

/** `one`'s feed, beside its bot's automations, where the panel beside it sets the automation up. */
const feedPath = (one: BotsAutomation) =>
	`/${storyWorkspace.slug}/bots/${one.bot.handle}/automations/${one.automation.id}`;

type Canvas = ReturnType<typeof within>;

/** The automation's own page, once it has loaded. */
async function openPanel(canvas: Canvas) {
	const toggle = await canvas.findByRole("switch", { name: "Automation on" });
	const page = toggle.closest("section");
	if (!page) throw new Error("The automation's switch is outside its page");
	return within(page);
}

/** The rows of the panel's Routines or Triggers, its add row last, once the automation has loaded. */
async function sectionRows(canvas: Canvas, section: "Routines" | "Triggers") {
	const panel = await openPanel(canvas);
	const group = await panel.findByRole("region", { name: section });
	return within(group).getAllByRole("button");
}

const ADD_ROW = /^Add (routine|trigger)$/;

/** Opens the dialog of the automation's first routine, or of its first trigger when it has no routine. */
async function openFirstTrigger(canvas: Canvas) {
	const rows = [
		...(await sectionRows(canvas, "Routines")),
		...(await sectionRows(canvas, "Triggers")),
	];
	const first = rows.find((row) => !ADD_ROW.test(row.textContent ?? ""));
	if (!first) throw new Error("No routine or trigger to open");
	await userEvent.click(first);
	return screen.findByRole("dialog");
}

/** Opens Add trigger's first step, the kinds of trigger: in the panel, or on an automation being made. */
async function openAddTrigger(canvas: Canvas, inPanel = false) {
	const where = inPanel ? await openPanel(canvas) : canvas;
	await userEvent.click(await where.findByRole("button", { name: "Add trigger" }));
	return screen.findByRole("dialog", { name: "Add a trigger" });
}

const meta = preview.meta({
	title: "Views/Automation editing",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...automationsAnswer(everyAutomation), ...appHandlers());
	},
});

/** The member can give this automation permission to read one project without letting it edit. */
export const ProjectAccess = meta.story({
	render: () => <StoryApp path={feedPath(overnight)} />,
	beforeEach({ msw }) {
		const { projectId, id } = overnight.automation;
		const endpoint = `${API}/projects/${projectId}/automations/${id}/project-access`;
		let settings: DirectChatAccess = { botRevision: 0, version: 0, default: "deny", projects: {} };
		msw.use(
			http.get(endpoint, () => HttpResponse.json({ botChanged: false, settings })),
			http.put(endpoint, async ({ request }) => {
				({ settings } = (await request.json()) as { settings: DirectChatAccess });
				return new HttpResponse(null, { status: 204 });
			}),
		);
	},
	play: async ({ canvas }) => {
		const page = await openPanel(canvas);
		await userEvent.click(await page.findByRole("button", { name: "Access to your projects" }));
		const dialog = within(await screen.findByRole("dialog", { name: "Access to your projects" }));
		const read = await dialog.findByRole("combobox", { name: "Read in Revenue" });
		await expect(read).toHaveTextContent("Deny");
		await userEvent.click(read);
		await userEvent.click(await screen.findByRole("option", { name: "Allow" }));
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(
				screen.queryByRole("dialog", { name: "Access to your projects" }),
			).not.toBeInTheDocument(),
		);
		await userEvent.click(await page.findByRole("button", { name: "Access to your projects" }));
		const saved = within(await screen.findByRole("dialog", { name: "Access to your projects" }));
		await expect(await saved.findByRole("combobox", { name: "Read in Revenue" })).toHaveTextContent(
			"Allow",
		);
		await expect(
			saved.getByRole("combobox", { name: "Make changes in Revenue" }),
		).toHaveTextContent("Deny");
	},
});

/** An automation with a routine in its panel: on, when it runs, where its result goes, Start a run, and ⋯. */
export const WithARoutine = meta.story({
	render: () => <StoryApp path={feedPath(overnight)} />,
	play: async ({ canvas }) => {
		const panel = await openPanel(canvas);
		await expect(
			await panel.findByRole("heading", { name: "Overnight outbound" }),
		).toBeInTheDocument();
		await expect(panel.getByRole("switch", { name: "Automation on" })).toBeChecked();
		await expect(await sectionRows(canvas, "Routines")).toHaveLength(2);
		await expect(panel.getByRole("button", { name: /^Daily at 6:00/ })).toBeInTheDocument();
		await expect(panel.getByRole("button", { name: "Start a run" })).toBeInTheDocument();
		await expect(panel.getByRole("button", { name: "Automation actions" })).toBeInTheDocument();
	},
});

/** Beside the feed, Instructions opens the editor and has the same level as Routines and Triggers. */
export const BesideTheFeed = meta.story({
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/chats/${feedId(overnight)}`}
		/>
	),
	play: async ({ canvas, userEvent }) => {
		await canvas.findByRole("log", { name: "Chat messages" });
		const details = canvas.getByRole("button", { name: /^Details\b/ });
		if (details.getAttribute("aria-pressed") !== "true") await userEvent.click(details);
		const instructions = await canvas.findByRole("region", { name: "Instructions" });
		const panel = within(canvas.getByRole("complementary", { name: "Automation" }));
		const title = panel.getByRole("heading", { level: 2, name: overnight.automation.name });
		const rename = () => within(title).getByRole("button", { name: /rename automation/i });
		rename().focus();
		await userEvent.keyboard("{Enter}");
		await expect(within(title).getByRole("textbox", { name: "Automation name" })).toHaveFocus();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(rename()).toHaveFocus());
		const edit = within(instructions).getByRole("button", { name: "Edit instructions" });
		await expect(edit).toBeVisible();
		await expect(within(instructions).queryByRole("button", { name: "Show more" })).toBeNull();
		for (const name of ["Instructions", "Routines", "Triggers"]) {
			await expect(canvas.getByRole("heading", { name, level: 3 })).toBeVisible();
		}
		edit.focus();
		await userEvent.keyboard("{Enter}");
		const dialog = await screen.findByRole("dialog", { name: "Instructions" });
		await expect(within(dialog).getByRole("textbox", { name: "Instructions" })).toHaveValue(
			overnight.automation.instructions,
		);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(edit).toHaveFocus());
	},
});

/** A routine opens in a dialog: when it runs, the note saying so in its time zone, Save and Remove. */
export const Trigger = meta.story({
	render: () => <StoryApp path={feedPath(overnight)} />,
	play: async ({ canvas }) => {
		const dialog = await openFirstTrigger(canvas);
		await expect(within(dialog).getByRole("heading", { name: "Routine" })).toBeInTheDocument();
		await expect(within(dialog).getByRole("radio", { name: "Daily" })).toBeChecked();
		await expect(within(dialog).getByText("Runs every day at 6:00.")).toBeInTheDocument();
		await expect(within(dialog).getByText("UTC")).toBeInTheDocument();
		await expect(within(dialog).getByRole("button", { name: "Save" })).toBeInTheDocument();
		await expect(within(dialog).getByRole("button", { name: "Remove" })).toBeInTheDocument();
	},
});

/** A zone chosen here applies to this routine when its changes are saved. */
export const ChoosingTimeZone = meta.story({
	render: () => <StoryApp path={feedPath(quarterClose)} />,
	play: async ({ canvas, userEvent }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await userEvent.click(dialog.getByRole("button", { name: /^Time zone/ }));
		await userEvent.type(dialog.getByRole("searchbox", { name: "Filter time zones" }), "Sydney");
		await userEvent.click(dialog.getByRole("button", { name: /^Sydney/ }));
		await expect(dialog.getByRole("button", { name: "Choose" })).toBeEnabled();
	},
});

/** Two routines and a webhook: each a row of its section, under which Add routine and Add trigger. */
export const SeveralTriggers = meta.story({
	beforeEach({ msw }) {
		msw.use(...automationsAnswer([...everyAutomation, releaseWatch]));
	},
	render: () => <StoryApp path={feedPath(releaseWatch)} />,
	play: async ({ canvas }) => {
		const routines = await sectionRows(canvas, "Routines");
		await expect(routines[0]).toHaveTextContent("Weekdays at 9:00");
		await expect(routines[0]).toHaveTextContent("Australia/Sydney");
		await expect(routines[1]).toHaveTextContent("Fri at 17:00");
		await expect(routines[1]).toHaveTextContent("America/Los_Angeles");
		await expect(routines[2]).toHaveTextContent("Add routine");
		const triggers = await sectionRows(canvas, "Triggers");
		await expect(triggers.map((row) => row.textContent)).toEqual(["WebhookWebhook", "Add trigger"]);
	},
});

/**
 * Add trigger's first step: the kinds of trigger, Sugabots' own, then the
 * connectors the bot has, found by typing. Routines are added
 * from their own section, so they are not among them.
 */
export const AddTrigger = meta.story({
	beforeEach({ msw }) {
		msw.use(...automationsAnswer([...everyAutomation, pullRequestReviews]), ...projectRepositories);
	},
	render: () => <StoryApp path={feedPath(pullRequestReviews)} />,
	play: async ({ canvas, userEvent }) => {
		const step = await openAddTrigger(canvas, true);
		await waitFor(() =>
			expect(within(step).getByRole("button", { name: /^Webhook/ })).toBeVisible(),
		);
		await expect(await within(step).findByRole("button", { name: /^GitHub/ })).toBeVisible();
		await expect(within(step).queryByRole("button", { name: /^Routine/ })).toBeNull();
		await expect(within(step).getByRole("link", { name: /^Add another connector/ })).toBeVisible();
		await userEvent.type(within(step).getByRole("searchbox", { name: "Filter triggers" }), "hook");
		await expect(within(step).getByRole("button", { name: /^Webhook/ })).toBeVisible();
		await expect(within(step).queryByRole("button", { name: /^GitHub/ })).toBeNull();
	},
});

/** Several times on some days of the week: a row per time, each with a way to remove it, and room for more. */
export const SeveralTimes = meta.story({
	render: () => <StoryApp path={feedPath(standups)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await expect(await dialog.findByRole("radio", { name: "Weekly" })).toBeChecked();
		await expect(dialog.getAllByRole("combobox", { name: /^Time / })).toHaveLength(3);
		await expect(dialog.getAllByRole("button", { name: /^Remove / })).toHaveLength(3);
		await expect(dialog.getByRole("button", { name: "Add a time" })).toBeInTheDocument();
		await expect(
			dialog.getByText("Runs every week on Mon, Wed and Fri at 9:00, 13:00 and 17:00."),
		).toBeInTheDocument();
	},
});

/** A time's picker open: a list below the chip, with the times other chips hold unpickable. */
export const PickingATime = meta.story({
	render: () => <StoryApp path={feedPath(standups)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await userEvent.click(dialog.getByRole("combobox", { name: "Time 1" }));
		const list = await screen.findByRole("listbox");
		await expect(within(list).getByRole("option", { name: "9:00" })).toHaveAttribute(
			"aria-selected",
			"true",
		);
		await expect(within(list).getByRole("option", { name: "13:00" })).toHaveAttribute(
			"aria-disabled",
			"true",
		);
	},
});

/** Every third month on its last day: Every and On the step through their values. */
export const Monthly = meta.story({
	render: () => <StoryApp path={feedPath(quarterClose)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await expect(await dialog.findByRole("status", { name: "Every" })).toHaveTextContent(
			"3 months",
		);
		await expect(dialog.getByRole("status", { name: "On the" })).toHaveTextContent("last day");
		await expect(
			dialog.getByText(/Runs every 3 months on the last day at 10:00/),
		).toBeInTheDocument();
	},
});

/** Automation actions, beside the automation's name, holds what else can be done: Rename automation, Duplicate and Delete. */
export const AutomationActions = meta.story({
	render: () => <StoryApp path={feedPath(overnight)} />,
	play: async ({ canvas, userEvent }) => {
		const panel = await openPanel(canvas);
		const actions = await panel.findByRole("button", { name: "Automation actions" });
		await userEvent.hover(actions);
		await waitFor(() => expect(screen.getByText("Automation actions")).toBeVisible());
		await userEvent.click(actions);
		await screen.findByRole("menu", { name: "Automation actions" });
		await expect(screen.getAllByRole("menuitem").map((item) => item.textContent?.trim())).toEqual([
			"Rename automation",
			"Duplicate",
			"Delete",
		]);
	},
});

/** Paused: its switch is off, and Start a run still works. */
export const Paused = meta.story({
	render: () => <StoryApp path={feedPath(churnReport)} />,
	play: async ({ canvas }) => {
		const panel = await openPanel(canvas);
		await expect(await panel.findByRole("switch", { name: "Automation on" })).not.toBeChecked();
		await expect(panel.getByRole("button", { name: "Start a run" })).toBeInTheDocument();
	},
});

/** The list supplies a name for the header while the automation loads. */
export const Loading = meta.story({
	beforeEach({ msw }) {
		msw.use(http.get(`${API}/projects/:projectId/automations`, () => delay("infinite")));
	},
	render: () => <StoryApp path={feedPath(overnight)} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { level: 1, name: overnight.automation.name }),
		).toBeVisible();
		await expect(canvas.getByRole("status")).toHaveTextContent("Loading automation…");
		await expect(canvas.queryByRole("switch", { name: "Automation on" })).toBeNull();
	},
});

/** A webhook: its address, its auth, and the status of its saved secret. */
export const Webhook = meta.story({
	render: () => <StoryApp path={feedPath(incidentIntake)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await expect(
			await dialog.findByText(new RegExp(`/webhooks/triggers/${incidentIntake.automation.id}$`)),
		).toBeInTheDocument();
		await expect(dialog.getByRole("combobox", { name: "Auth: HMAC" })).toBeInTheDocument();
		await expect(
			dialog.getByRole("combobox", { name: "Delivery ID: Every call runs" }),
		).toBeInTheDocument();
		await expect(dialog.getByLabelText("Header")).toHaveValue("X-Signature");
		await expect(dialog.queryByLabelText("Signing secret")).toBeNull();
		await waitFor(() => expect(dialog.getByText("Secret saved")).toBeVisible());
	},
});

const unsigned = placed(4, "Incident intake", oncall, {
	kind: "webhook",
	secretStatus: "none",
	auth: { kind: "bearer" },
});

/** Unsigned webhooks continue to work while an editor reviews authentication. */
export const UnsignedWebhook = meta.story({
	globals: PHONE,
	beforeEach({ msw }) {
		msw.use(...automationsAnswer([unsigned]));
	},
	render: () => <StoryApp path={feedPath(incidentIntake)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await expect(dialog.getByText(/Anyone with the address/)).toBeInTheDocument();
	},
});

/** Enter saves a pasted secret on a previously unsigned webhook. */
export const SetWebhookSecret = meta.story({
	...UnsignedWebhook.input,
	beforeEach({ msw }) {
		const items = [unsigned];
		msw.use(
			...automationsAnswer(items),
			http.post(
				`${API}/projects/:projectId/automations/:automationId/triggers/:triggerId/secret`,
				async ({ request }) => {
					if (
						((await request.json()) as { secret: string }).secret !==
						"a-new-test-secret-for-deliveries"
					)
						return new HttpResponse(null, { status: 400 });
					items[0] = placed(4, "Incident intake", oncall, {
						kind: "webhook",
						secretStatus: "set",
						auth: { kind: "bearer" },
					});
					return HttpResponse.json({ secret: null });
				},
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await userEvent.click(dialog.getByRole("button", { name: "Set secret" }));
		await userEvent.type(
			await screen.findByLabelText("Token"),
			"a-new-test-secret-for-deliveries{Enter}",
		);
		await expect(await dialog.findByText("Secret saved")).toBeInTheDocument();
	},
});

/** A legacy bearer secret must be replaced before switching verification methods. */
export const LegacyBearerWebhook = meta.story({
	beforeEach({ msw }) {
		msw.use(...automationsAnswer([deployCheck]));
	},
	render: () => <StoryApp path={feedPath(deployCheck)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await expect(dialog.getByRole("combobox", { name: "Auth: Bearer" })).toBeDisabled();
		await expect(dialog.getByRole("combobox", { name: "Source: Generic" })).toBeDisabled();
		await expect(dialog.getByRole("button", { name: "Replace secret" })).toBeEnabled();
	},
});

/** A generated replacement is shown once alongside its address. */
export const GeneratedSecret = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.post(
				`${API}/projects/:projectId/automations/:automationId/triggers/:triggerId/secret`,
				() => HttpResponse.json({ secret: "whsec_example_generated_secret" }),
			),
		);
	},
	render: () => <StoryApp path={feedPath(incidentIntake)} />,
	play: async ({ canvas, userEvent }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await userEvent.click(dialog.getByRole("button", { name: "Replace secret" }));
		await userEvent.click(await screen.findByRole("button", { name: "Generate secret" }));
		await screen.findByText("whsec_example_generated_secret");
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.getByText("whsec_example_generated_secret")).toBeVisible());
	},
});

/** A webhook can switch among automatic detection, a named header, and running every call. */
export const DeliveryIdHeader = meta.story({
	beforeEach({ msw }) {
		let automation: Automation = {
			...incidentIntake.automation,
			triggers: automationTriggers(incidentIntake.automation.id, {
				kind: "webhook",
				secretStatus: "set",
				auth: { kind: "hmac", header: "X-Signature", algorithm: "sha256", encoding: "hex" },
			}),
		};
		const item = { ...incidentIntake, automation };
		msw.use(
			...automationsAnswer([item]),
			http.put(
				`${API}/projects/:projectId/automations/:automationId/triggers/:triggerId`,
				async ({ request, params }) => {
					const { trigger: input } = (await request.json()) as { trigger: AutomationTriggerInput };
					if (input.kind !== "webhook") return HttpResponse.json({}, { status: 400 });
					const { deliveryIdHeader, ...settings } = input;
					automation = {
						...automation,
						triggers: automation.triggers.map((trigger) =>
							trigger.kind === "webhook" && trigger.id === params.triggerId
								? {
										...trigger,
										...settings,
										deliveryIdHeader:
											deliveryIdHeader === undefined
												? trigger.deliveryIdHeader
												: typeof deliveryIdHeader === "string"
													? deliveryIdHeader
													: deliveryIdHeader === null
														? null
														: undefined,
									}
								: trigger,
						),
					};
					item.automation = automation;
					return HttpResponse.json({ automation, secrets: [] });
				},
			),
		);
	},
	render: () => <StoryApp path={feedPath(incidentIntake)} />,
	play: async ({ canvas, userEvent }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await dialog.findByText("Secret saved");
		await userEvent.click(
			dialog.getByRole("combobox", { name: "Delivery ID: Automatic detection" }),
		);
		await userEvent.click(await screen.findByRole("option", { name: "Use a header" }));
		const field = await dialog.findByLabelText("Delivery ID header");
		await waitFor(() => expect(field).toBeEnabled());
		await expect(field).toHaveValue("Idempotency-Key");
		await userEvent.clear(field);
		await userEvent.type(field, "X-Request-Id{Enter}");
		await waitFor(async () => {
			const saved = dialog.getByLabelText("Delivery ID header");
			await expect(saved).not.toBe(field);
			await expect(saved).toBeEnabled();
			await expect(saved).toHaveValue("X-Request-Id");
		});
		await userEvent.keyboard("{Escape}");
		const updated = within(await openFirstTrigger(canvas));
		await updated.findByText("Secret saved");
		await waitFor(() =>
			expect(updated.getByLabelText("Delivery ID header")).toHaveValue("X-Request-Id"),
		);
		await userEvent.clear(updated.getByLabelText("Delivery ID header"));
		await userEvent.tab();
		const everyCall = await updated.findByRole("combobox", {
			name: "Delivery ID: Every call runs",
		});
		await waitFor(() => expect(everyCall).toBeEnabled());
		await userEvent.click(everyCall);
		await userEvent.click(await screen.findByRole("option", { name: "Automatic detection" }));
		const automatic = await updated.findByRole("combobox", {
			name: "Delivery ID: Automatic detection",
		});
		await waitFor(() => expect(automatic).toBeEnabled());
		await userEvent.keyboard("{Escape}");
		const reopened = within(await openFirstTrigger(canvas));
		await reopened.findByText("Secret saved");
		await expect(
			reopened.getByRole("combobox", { name: "Delivery ID: Automatic detection" }),
		).toBeInTheDocument();
	},
});

/** The delivery header stays usable in the compact phone trigger editor. */
export const DeliveryIdHeaderOnAPhone = meta.story({
	...DeliveryIdHeader.input,
	globals: { ...PHONE, theme: "light" },
	play: (context) => DeliveryIdHeader.input.play?.(context),
});

/** Slack supplies the signing secret. */
export const SlackWebhook = meta.story({
	render: () => <StoryApp path={feedPath(slackMentions)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await expect(
			await dialog.findByRole("combobox", { name: "Source: Slack" }),
		).toBeInTheDocument();
		await expect(dialog.queryByLabelText("Header")).toBeNull();
		await userEvent.click(dialog.getByRole("button", { name: "Replace secret" }));
		const form = within(await screen.findByRole("dialog", { name: "Replace secret" }));
		await expect(form.getByLabelText("Signing secret")).toHaveValue("");
		await expect(form.queryByRole("button", { name: "Generate secret" })).toBeNull();
	},
});

/** The source menu: Generic, then the webhook sources, whose signing is known, each with its logo; picking one closes it. */
export const SourceMenu = meta.story({
	render: () => <StoryApp path={feedPath(incidentIntake)} />,
	play: async ({ canvas, userEvent }) => {
		const dialog = within(await openFirstTrigger(canvas));
		const source = await dialog.findByRole("combobox", { name: "Source: Generic" });
		await waitFor(() => expect(source).toBeEnabled());
		await userEvent.click(source);
		const list = await screen.findByRole("listbox");
		for (const source of ["Generic", "GitHub", "Stripe", "Slack", "Linear"]) {
			await expect(within(list).getByRole("option", { name: source })).toBeInTheDocument();
		}
		await userEvent.click(within(list).getByRole("option", { name: "Stripe" }));
		await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
	},
});

/** Basic auth: a username to set, and a password. */
export const BasicWebhook = meta.story({
	render: () => <StoryApp path={feedPath(signups)} />,
	play: async ({ canvas }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await expect(await dialog.findByLabelText("Username")).toHaveValue("sugabots");
		await userEvent.click(dialog.getByRole("button", { name: "Replace secret" }));
		await expect(await screen.findByLabelText("Password")).toHaveValue("");
	},
});

/** A blank field generates a signing secret when the automation is saved. */
export const NewWebhook = meta.story({
	render: () => <StoryApp path={newInRevenue} />,
	play: async ({ canvas, userEvent }) => {
		const step = await openAddTrigger(canvas);
		await userEvent.click(within(step).getByRole("button", { name: /^Webhook/ }));
		const dialog = within(await screen.findByRole("dialog", { name: "Webhook" }));
		await expect(dialog.getByRole("combobox", { name: "Auth: HMAC" })).toBeInTheDocument();
		await expect(dialog.getByLabelText("Signing secret")).toHaveValue("");
		await expect(dialog.getByLabelText("Delivery ID header")).toHaveValue("Idempotency-Key");
		await expect(dialog.getByText(/Leave blank to generate a secret/)).toBeInTheDocument();
		await expect(dialog.getByRole("button", { name: "Add trigger" })).toBeEnabled();
	},
});

/** The editor must confirm the warning before adding an unsigned webhook. */
export const NoAuthentication = meta.story({
	render: NewWebhook.input.render,
	play: async (context) => {
		await NewWebhook.input.play?.(context);
		await context.userEvent.click(screen.getByRole("button", { name: "No authentication" }));
		const warning = within(
			await screen.findByRole("dialog", { name: "Allow requests without authentication?" }),
		);
		await context.userEvent.click(warning.getByRole("button", { name: "Use no authentication" }));
		const webhook = within(await screen.findByRole("dialog", { name: "Webhook" }));
		await expect(webhook.getByRole("button", { name: "Require authentication" })).toBeVisible();
		await expect(webhook.getByRole("button", { name: "Add trigger" })).toBeEnabled();
	},
});

/** A repository's events: which of the repositories its project's GitHub app reaches, and what happening there runs it. */
export const RepositoryTrigger = meta.story({
	beforeEach({ msw }) {
		msw.use(...automationsAnswer([...everyAutomation, pullRequestReviews]), ...projectRepositories);
	},
	render: () => <StoryApp path={feedPath(pullRequestReviews)} />,
	play: async ({ canvas }) => {
		const panel = await openPanel(canvas);
		await expect(await panel.findByRole("button", { name: /^On acme\/web/ })).toBeInTheDocument();
		const dialog = within(await openFirstTrigger(canvas));
		// The project's GitHub app, then its repositories, load once the trigger opens.
		await expect(
			await dialog.findByRole("switch", { name: "A pull request is reviewed" }),
		).toBeChecked();
		await expect(dialog.getByRole("switch", { name: "Checks fail" })).not.toBeChecked();
	},
});

/** An upgraded trigger still shows its repository and lets members change events without a new app. */
export const RepositoryFromPreviousApp = meta.story({
	globals: { ...PHONE, theme: "light" },
	beforeEach({ msw }) {
		msw.use(
			...migratedRepositoryAnswers(),
			http.get(`${API}/projects/:projectId/connectors`, () => HttpResponse.json([])),
		);
	},
	render: () => <StoryApp path={feedPath(migratedRepository)} />,
	play: async ({ canvas, userEvent }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await waitFor(() => expect(dialog.getByText(/previous GitHub app/)).toBeVisible());
		await expect(dialog.getByText("acme/web")).toBeVisible();
		await expect(dialog.getByRole("link", { name: "Connectors page" })).toBeVisible();
		await expect(dialog.getByRole("switch", { name: "A pull request is reviewed" })).toBeChecked();
		await userEvent.click(dialog.getByRole("switch", { name: "Checks fail" }));
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const reopened = within(await openFirstTrigger(canvas));
		await waitFor(() => expect(reopened.getByText(/previous GitHub app/)).toBeVisible());
		await expect(reopened.getByRole("switch", { name: "Checks fail" })).toBeChecked();
	},
});

/** The current repository is shown separately when the bot has another app, even for the same repository. */
export const RepositoryFromPreviousAppWithReplacement = meta.story({
	globals: { theme: "dark" },
	beforeEach({ msw }) {
		msw.use(...migratedRepositoryAnswers(), ...projectRepositories);
	},
	render: () => <StoryApp path={feedPath(migratedRepository)} />,
	play: async ({ canvas, userEvent }) => {
		const dialog = within(await openFirstTrigger(canvas));
		await waitFor(() => expect(dialog.getByText(/previous GitHub app/)).toBeVisible());
		await expect(dialog.getByText("Current repository")).toBeVisible();
		await expect(dialog.getByRole("switch", { name: "A pull request is reviewed" })).toBeChecked();
		await waitFor(() => expect(dialog.getByText(/Pick one of .* to switch apps/)).toBeVisible());
		await expect(dialog.getByRole("button", { name: "acme/web" })).toBeVisible();
		await userEvent.click(dialog.getByRole("switch", { name: "Checks fail" }));
		await userEvent.click(dialog.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		const reopened = within(await openFirstTrigger(canvas));
		await waitFor(() => expect(reopened.getByText(/previous GitHub app/)).toBeVisible());
		await expect(reopened.getByRole("switch", { name: "Checks fail" })).toBeChecked();
	},
});

/** A new automation on a repository waits for one to be picked, from its project's. */
export const NewRepositoryAutomation = meta.story({
	beforeEach({ msw }) {
		msw.use(...projectRepositories);
	},
	render: () => <StoryApp path={newInRevenue} />,
	play: async ({ canvas, userEvent }) => {
		const step = await openAddTrigger(canvas);
		await userEvent.click(await within(step).findByRole("button", { name: /^GitHub/ }));
		const dialog = within(await screen.findByRole("dialog", { name: "GitHub" }));
		await expect(dialog.getByRole("button", { name: "Add trigger" })).toBeDisabled();
		await userEvent.click(await dialog.findByRole("button", { name: "acme/infra" }));
		await userEvent.click(dialog.getByRole("button", { name: "Add trigger" }));
		await expect(
			await canvas.findByRole("button", { name: /^On acme\/infra/ }),
		).toBeInTheDocument();
	},
});

/** A new automation starts with no routines or triggers, and waits for a name and instructions. */
export const NewAutomation = meta.story({
	render: () => <StoryApp path={newInRevenue} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("heading", { level: 1, name: "New automation" }),
		).toBeInTheDocument();
		await expect(canvas.getByText("No routines")).toBeInTheDocument();
		await expect(canvas.getByText("No triggers")).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Create automation" })).toBeDisabled();
		await expect(canvas.queryByRole("switch", { name: "On" })).toBeNull();
	},
});

/** The project default and the same bot by name are separate choices. */
export const ProjectBot = meta.story({
	render: () => <StoryApp path={`${inEngineering}/new`} />,
	play: async ({ canvas, userEvent }) => {
		const bot = await canvas.findByRole("combobox", {
			name: "Bot: Use project default (Linear Handler)",
		});
		await userEvent.click(bot);
		const named = await screen.findByRole("option", { name: linearHandler.name });
		await waitFor(() => expect(named).toBeVisible());
	},
});

/** A missing bot stays named until a Manager chooses a replacement. */
export const MissingBot = meta.story({
	beforeEach({ msw }) {
		let saved: Automation = {
			...morningBrief.automation,
			projectId: engineering.id,
			targetBotId: growthDesk.id,
		};
		msw.use(
			http.get(`${API}/projects/${engineering.id}/automations`, () =>
				HttpResponse.json([
					{
						...saved,
						...(saved.targetBotId === growthDesk.id && { unavailableBotName: growthDesk.name }),
					},
				]),
			),
			http.patch(
				`${API}/projects/${engineering.id}/automations/${saved.id}`,
				async ({ request }) => {
					const { changes } = (await request.json()) as { changes: AutomationUpdate };
					saved = { ...saved, ...changes };
					return HttpResponse.json({ automation: saved, secrets: [] });
				},
			),
		);
	},
	render: () => <StoryApp path={`${inEngineering}/${morningBrief.automation.id}`} />,
	play: async ({ canvas }) => {
		const panel = await openPanel(canvas);
		await expect(await panel.findByText(/Growth Desk is unavailable.*Manager/)).toBeVisible();
		await expect(panel.queryByRole("button", { name: "Start a run" })).toBeNull();
	},
});

/** A new target allows the automation to run again. */
export const ReplaceMissingBot = meta.story({
	...MissingBot.input,
	globals: PHONE,
	play: async ({ canvas, userEvent }) => {
		const bot = await canvas.findByRole("combobox", { name: "Bot: Growth Desk (unavailable)" });
		await waitFor(() => expect(bot).toBeEnabled());
		await userEvent.click(bot);
		await userEvent.click(await screen.findByRole("option", { name: oncall.name }));
		await expect(await canvas.findByRole("combobox", { name: "Bot: On-call" })).toBeEnabled();
		await expect(canvas.queryByText(/Growth Desk is unavailable/)).toBeNull();
	},
});

/** A routine added: Weekly adds a row of days. */
export const ChoosingDays = meta.story({
	render: () => <StoryApp path={newInRevenue} />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Add routine" }));
		const dialog = within(await screen.findByRole("dialog", { name: "Routine" }));
		await userEvent.click(dialog.getByRole("radio", { name: "Weekly" }));
		const friday = dialog.getByRole("button", { name: "Friday", pressed: false });
		await userEvent.click(friday);
		await expect(friday).toHaveAttribute("aria-pressed", "true");
		await expect(dialog.getByText(/Runs every week on Mon and Fri at 9:00/)).toBeInTheDocument();
		await userEvent.click(dialog.getByRole("button", { name: "Add routine" }));
		await expect(
			await canvas.findByRole("button", { name: /^Mon Fri at 9:00/ }),
		).toBeInTheDocument();
	},
});

/** Somebody who may not manage a bot's automations reads them without the controls to change them. */
export const AsAnEditor = meta.story({
	beforeEach({ msw }) {
		// A bot's automations are its default project's, so what may be done with them is the bot's.
		const asEditor = storyBots.map((bot) => ({
			...bot,
			permissions: {
				...bot.permissions,
				resources: {
					...bot.permissions.resources,
					manageAutomations: false,
					pauseAutomations: false,
					runAutomations: false,
				},
			},
		}));
		msw.use(
			...automationsAnswer(everyAutomation),
			...appHandlers({ role: "editor", bots: asEditor }),
		);
	},
	render: () => <StoryApp path={feedPath(overnight)} />,
	play: async ({ canvas }) => {
		const panel = await openPanel(canvas);
		await expect(
			await panel.findByRole("heading", { name: "Overnight outbound" }),
		).toBeInTheDocument();
		const toggle = panel.getByRole("switch", { name: "Automation on" });
		await expect(toggle).toHaveAttribute("aria-disabled", "true");
		// Why it is off is said in the panel, and read with the switch.
		await expect(toggle).toHaveAccessibleDescription(
			"Only someone who may change this automation can turn it on or off.",
		);
		await expect(panel.queryByRole("button", { name: "Start a run" })).toBeNull();
		await expect(panel.queryByRole("button", { name: "Automation actions" })).toBeNull();
		await expect(panel.queryByRole("button", { name: /rename automation/i })).toBeNull();
		await expect(canvas.queryByRole("link", { name: "New automation" })).toBeNull();
		await expect(panel.getByText("Daily at 6:00")).toBeInTheDocument();
		await expect(panel.queryByRole("button", { name: /^Daily at 6:00/ })).toBeNull();
		await expect(panel.queryByRole("button", { name: "Add routine" })).toBeNull();
		await expect(panel.queryByRole("button", { name: "Add trigger" })).toBeNull();
		await expect(panel.queryByRole("button", { name: "Edit instructions" })).toBeNull();
	},
});

/** On a phone, Instructions stays in view when the keyboard opens below the new automation. */
export const PhoneNewAutomation = meta.story({
	globals: PHONE,
	render: () => (
		<StoryApp path={`/${storyWorkspace.slug}/bots/${accountManager.handle}/automations/new`} />
	),
	play: async ({ canvas, userEvent }) => {
		await expect(
			await canvas.findByRole("link", { name: "Back to Automations" }),
		).toBeInTheDocument();
		await expect(
			await canvas.findByRole("heading", { name: "New automation" }),
		).toBeInTheDocument();
		await expect(canvas.getByRole("button", { name: "Create automation" })).toBeInTheDocument();

		const instructions = canvas.getByRole("textbox", { name: "Instructions" });
		await userEvent.click(instructions);
		document.documentElement.style.setProperty("--visible-height", "340px");
		await waitFor(() => {
			expect(instructions).toHaveFocus();
			const bounds = instructions.getBoundingClientRect();
			expect(bounds.top).toBeGreaterThan(0);
			expect(bounds.bottom).toBeLessThan(340);
		});
	},
});
