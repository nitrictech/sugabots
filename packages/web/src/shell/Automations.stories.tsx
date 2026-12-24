import type { Automation, AutomationUpdate, ProjectChatList, Run } from "@sugabots/contracts";
import { Conflict, Forbidden } from "@sugabots/contracts/http";
import { testMember } from "@sugabots/contracts/testing";
import { userText } from "@sugabots/errors";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { type ComponentProps, useState } from "react";
import { expect, fn, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { growthDesk, leadResearcher, storyBots } from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyChatDetails,
	storyChatFor,
	storyMember,
	storyWorkspace,
} from "@/story-app.test-support.tsx";
import { AutomationListView } from "./Automations.tsx";

/*
 * A bot's automations, opened from the sidebar or beside its chat. Each row shows
 * how the automation stands and the beginning of its instructions.
 */

const API = import.meta.env.VITE_API_URL as string;

const outbound = {
	id: "0199a3a0-0000-7000-8000-0000000003b1",
	feed: "0199a3a0-0000-7000-8000-0000000003b2",
	run: "0199a3a0-0000-7000-8000-0000000003b3",
	quiet: "0199a3a0-0000-7000-8000-0000000003b4",
};
const renewals = { id: "0199a3a0-0000-7000-8000-0000000003b5" };

const bot = {
	kind: "bot" as const,
	id: growthDesk.id,
	name: growthDesk.name,
	handle: growthDesk.handle,
	color: growthDesk.color,
	eyes: growthDesk.eyes,
	shape: growthDesk.shape,
};

/** A message in the automation's feed, by its bot or by you. */
function posted(id: string, author: "bot" | "you", text: string, at: string, resultOf?: string) {
	return {
		kind: "message",
		message: {
			id: `0199a3a0-0000-7000-8000-0000000006${id}`,
			chatId: outbound.feed,
			author: author === "bot" ? bot : testMember({ id: storyMember.id, name: storyMember.name }),
			status: "complete",
			parts: [{ type: "text", text }],
			content: text,
			createdAt: at,
			...(resultOf && {
				automationResultOf: {
					runId: resultOf,
					chatId: resultOf,
					automationId: outbound.id,
					automationName: "Overnight outbound",
				},
			}),
		},
	};
}

function automation(
	id: string,
	projectId: string,
	name: string,
	instructions: string,
	state: Automation["state"],
): Automation {
	return {
		id,
		workspaceId: storyWorkspace.id,
		projectId,
		targetBotId: null,
		name,
		instructions,
		triggers: [
			{
				id: `${id.slice(0, -2)}c1`,
				kind: "routine",
				schedule: { repeat: "cron", expression: "0 6 * * *" },
				timezone: "Australia/Sydney",
				nextScheduledAt: null,
			},
		],
		state,
		createdById: null,
		pausedAfterFailures: false,
		createdAt: "2026-09-01T00:00:00.000Z",
		updatedAt: "2026-09-18T06:01:00.000Z",
	};
}

const outboundAutomation = automation(
	outbound.id,
	growthDesk.defaultProjectId,
	"Overnight outbound",
	"Queue the overnight leads and draft replies to anyone who answered. Flag anyone asking about pricing so the account manager can follow up first thing.",
	"enabled",
);
const renewalsAutomation = automation(
	renewals.id,
	growthDesk.defaultProjectId,
	"Renewal reminders",
	"Remind the account owners of renewals due in the next 30 days.",
	"paused",
);

const outboundError = "Gmail refused the connection: the token has expired.";
const outboundFailure: Run = {
	id: outbound.run,
	rootChatId: outbound.feed,
	automationId: outbound.id,
	workspaceId: storyWorkspace.id,
	botId: growthDesk.id,
	chatId: outbound.run,
	automationName: "Overnight outbound",
	instructions: outboundAutomation.instructions,
	trigger: {
		kind: "routine",
		scheduledAt: "2026-09-18T06:00:00.000Z",
		acceptedAt: "2026-09-18T06:00:00.000Z",
	},
	acceptedAt: "2026-09-18T06:00:00.000Z",
	startedAt: "2026-09-18T06:00:00.000Z",
	finishedAt: "2026-09-18T06:00:12.000Z",
	resolvedAt: null,
	state: "failed",
	error: outboundError,
	posted: false,
};

const chatList: ProjectChatList = {
	chats: [],
	runs: [],
	automations: [
		{
			automation: {
				id: outbound.id,
				name: "Overnight outbound",
				state: "enabled",
				pausedAfterFailures: false,
			},
			chat: {
				kind: "automation_feed",
				id: outbound.feed,
				workspaceId: storyWorkspace.id,
				title: "Overnight outbound",
				createdAt: "2026-09-01T00:00:00.000Z",
				updatedAt: "2026-09-18T06:00:00.000Z",
				projectId: growthDesk.defaultProjectId,
				botId: growthDesk.id,
				automationId: outbound.id,
			},
			mentionsYou: false,
			status: {
				failing: true,
				latestRun: {
					id: outboundFailure.id,
					state: outboundFailure.state,
					posted: outboundFailure.posted,
					acceptedAt: outboundFailure.acceptedAt,
					error: outboundFailure.error,
				},
			},
		},
		{
			automation: {
				id: renewals.id,
				name: "Renewal reminders",
				state: "paused",
				pausedAfterFailures: false,
			},
			chat: null,
			mentionsYou: false,
			status: { failing: false, latestRun: null },
		},
	],
};

function automationHandlers() {
	const feed = {
		...storyChatDetails(growthDesk),
		chat: {
			...storyChatDetails(growthDesk).chat,
			id: outbound.feed,
			rootChatId: outbound.feed,
			kind: "automation_feed" as const,
			title: "Overnight outbound",
		},
		automation: {
			id: outbound.id,
			projectId: growthDesk.defaultProjectId,
			state: "enabled" as const,
			failed: true,
			pausedAfterFailures: false,
		},
	};
	return [
		// Both automations are Growth Desk's, so its default project lists them and every other none.
		http.get(`${API}/projects/:projectId/chats`, ({ params }) =>
			HttpResponse.json(
				params.projectId === growthDesk.defaultProjectId
					? chatList
					: { chats: [], automations: [], runs: [] },
			),
		),
		http.get(`${API}/projects/:projectId/automations`, ({ params }) =>
			HttpResponse.json(
				[outboundAutomation, renewalsAutomation].filter(
					(one) => one.projectId === params.projectId,
				),
			),
		),
		http.get(`${API}/chats/${outbound.feed}`, () => HttpResponse.json(feed)),
		http.get(`${API}/chats/${outbound.feed}/messages`, () =>
			HttpResponse.json({
				items: [
					{
						kind: "run",
						id: outbound.quiet,
						chatId: outbound.quiet,
						automationName: "Overnight outbound",
						triggerKind: "routine",
						state: "completed",
						error: null,
						reply: null,
						createdAt: "2026-09-16T06:00:00.000Z",
					},
					posted(
						"01",
						"bot",
						"Queued 41 leads. Three replied overnight; drafts are in your outbox.",
						"2026-09-17T06:01:00.000Z",
						"0199a3a0-0000-7000-8000-0000000003a7",
					),
					posted(
						"02",
						"you",
						"Thanks. Hold the Acme one until Monday.",
						"2026-09-17T09:14:00.000Z",
					),
					posted("03", "bot", "Held. It goes out Monday at 9:00.", "2026-09-17T09:15:00.000Z"),
					{
						kind: "run",
						id: outbound.run,
						chatId: outbound.run,
						automationName: "Overnight outbound",
						triggerKind: "routine",
						state: "failed",
						error: "Gmail refused the connection: the token has expired.",
						reply: null,
						createdAt: "2026-09-18T06:00:00.000Z",
					},
				],
				nextCursor: null,
			}),
		),
		...appHandlers(),
	];
}

const meta = preview.meta({
	title: "Views/Automations page",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(...automationHandlers());
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/automations/${outbound.id}`}
		/>
	),
});

async function loadedPage(canvas: ReturnType<typeof within>) {
	await canvas.findByRole("switch", { name: "Automation on" });
	return canvas.getByRole("region", { name: outboundAutomation.name });
}

/**
 * An automation's own page, under "Growth Desk / Automations": its switch and
 * Start a run at the top, then its instructions, written straight into, and its
 * triggers. The bot's sidebar marks its Automations, one of whose last runs failed.
 */
export const Default = meta.story({
	play: async ({ canvas }) => {
		const page = await loadedPage(canvas);
		const title = within(page).getByRole("heading", { level: 1, name: outboundAutomation.name });
		await expect(title).toBeVisible();
		const breadcrumb = within(page).getByRole("navigation", { name: "Breadcrumb" });
		await expect(within(breadcrumb).getByRole("link", { name: "Automations" })).toBeVisible();
		const header = breadcrumb.closest("header");
		await expect(header).not.toContainElement(title);
		await expect(header).toContainElement(
			within(page).getByRole("button", { name: /rename automation/i }),
		);
		await expect(breadcrumb).not.toHaveTextContent(outboundAutomation.name);
		await expect(within(page).getByRole("button", { name: "Start a run" })).toBeVisible();
		await expect(within(page).getByRole("switch", { name: "Automation on" })).toBeChecked();
		await expect(within(page).getByRole("textbox", { name: "Instructions" })).toHaveValue(
			outboundAutomation.instructions,
		);
		const sidebar = canvas.getByRole("navigation", { name: `${growthDesk.name}'s pages` });
		await expect(within(sidebar).getByRole("link", { name: /^Automations/ })).toHaveAttribute(
			"aria-current",
			"page",
		);
	},
});

const renameOpenAutomation = fn<(changes: AutomationUpdate) => void>();

/** Rename from the header or its actions menu. The page heading keeps the saved name. */
export const RenameOpenAutomation = meta.story({
	beforeEach({ msw }) {
		// The API as it keeps the automation: what is saved is what the automation is read as after.
		let saved = outboundAutomation;
		msw.use(
			http.patch(`${API}/projects/:projectId/automations/${outbound.id}`, async ({ request }) => {
				const { changes } = (await request.json()) as { changes: AutomationUpdate };
				renameOpenAutomation(changes);
				saved = { ...saved, ...changes };
				return HttpResponse.json({ automation: saved, secrets: [] });
			}),
			http.get(`${API}/projects/:projectId/automations`, ({ params }) =>
				HttpResponse.json(
					params.projectId === growthDesk.defaultProjectId ? [saved, renewalsAutomation] : [],
				),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const page = within(await loadedPage(canvas));
		const actions = await page.findByRole("button", { name: "Automation actions" });
		const startFromMenu = async () => {
			await userEvent.click(actions);
			await userEvent.click(await screen.findByRole("menuitem", { name: "Rename automation" }));
			await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
			await waitFor(() =>
				expect(page.getByRole("textbox", { name: "Automation name" })).toHaveFocus(),
			);
		};
		const titleButton = () =>
			page.getByRole("button", { name: `${outboundAutomation.name}, rename automation` });
		const header = titleButton().closest("header");
		const name = within(titleButton()).getByText(outboundAutomation.name);
		await userEvent.hover(name);
		await waitFor(() => expect(screen.getByText("Rename")).toBeVisible());
		await userEvent.click(name);
		const input = page.getByRole("textbox", { name: "Automation name" });
		await expect(header).toContainElement(input);
		await expect(
			page.getByRole("heading", { level: 1, name: outboundAutomation.name }),
		).toBeVisible();
		await expect(input).toHaveFocus();
		await expect(input).toHaveValue(outboundAutomation.name);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(titleButton()).toHaveFocus());
		await startFromMenu();
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(actions).toHaveFocus());
		await startFromMenu();
		await userEvent.keyboard("{Enter}");
		await expect(renameOpenAutomation).not.toHaveBeenCalled();
		await userEvent.click(titleButton());
		await userEvent.keyboard("Overnight leads{Enter}");
		await expect(await page.findByRole("heading", { name: "Overnight leads" })).toBeVisible();
		// Saved once, as the new name: Enter on the unchanged one sent nothing.
		await expect(renameOpenAutomation).toHaveBeenCalledTimes(1);
		await expect(renameOpenAutomation).toHaveBeenCalledWith({ name: "Overnight leads" });
	},
});

/** The same rename controls work on a phone, where the menu also holds Start a run. */
export const RenameOpenAutomationOnAPhone = meta.story({
	...RenameOpenAutomation.input,
	globals: { viewport: { value: "mobile1" } },
});

const editedInstructions = `${outboundAutomation.instructions} Skip weekends.`;

/** The automation's instructions, written straight into on its page and saved once the box is left. */
export const EditingInstructions = meta.story({
	beforeEach({ msw }) {
		// The API as it keeps the automation: what is saved is what the automation is read as after.
		let saved = outboundAutomation;
		msw.use(
			http.patch(`${API}/projects/:projectId/automations/${outbound.id}`, async ({ request }) => {
				const { changes: update } = (await request.json()) as { changes: AutomationUpdate };
				saved = { ...saved, ...update };
				return HttpResponse.json({ automation: saved, secrets: [] });
			}),
			http.get(`${API}/projects/:projectId/automations`, ({ params }) =>
				HttpResponse.json(
					params.projectId === growthDesk.defaultProjectId ? [saved, renewalsAutomation] : [],
				),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const field = await canvas.findByRole("textbox", { name: "Instructions" });
		await expect(field).toHaveValue(outboundAutomation.instructions);
		await userEvent.type(field, " Skip weekends.");
		await userEvent.tab();

		// Back to the list, and the automation opened again, reads what was saved.
		const page = await loadedPage(canvas);
		await userEvent.click(within(page).getByRole("link", { name: "Automations" }));
		await userEvent.click(await canvas.findByRole("link", { name: /^Overnight outbound/ }));
		await waitFor(() =>
			expect(canvas.getByRole("textbox", { name: "Instructions" })).toHaveValue(editedInstructions),
		);
	},
});

/** Add trigger, in the section under the automation's routines, starts by choosing the kind. */
export const AddingTrigger = meta.story({
	play: async ({ canvas, userEvent }) => {
		const routines = await canvas.findByRole("region", { name: "Routines" });
		await expect(within(routines).getByRole("button", { name: /^Daily at 6:00/ })).toBeVisible();
		const triggers = canvas.getByRole("region", { name: "Triggers" });
		await userEvent.click(within(triggers).getByRole("button", { name: "Add trigger" }));
		const dialog = await within(document.body).findByRole("dialog", { name: "Add a trigger" });
		await waitFor(() =>
			expect(within(dialog).getByRole("button", { name: /^Webhook/ })).toBeVisible(),
		);
	},
});

const listPath = `/${storyWorkspace.slug}/bots/${growthDesk.handle}/automations`;

/** What a pointer at the middle of `target` would hit. */
function hitAtCenter(target: Element) {
	const { x, y, width, height } = target.getBoundingClientRect();
	return target.ownerDocument.elementFromPoint(x + width / 2, y + height / 2);
}

type ListViewProps = ComponentProps<typeof AutomationListView>;

const owner = { bot: growthDesk };

/** Growth Desk's automations as its list shows them: one whose last run failed, and one paused. */
const shown: NonNullable<ListViewProps["automations"]> = chatList.automations.map((row) => ({
	...row,
	definition: [outboundAutomation, renewalsAutomation].find(({ id }) => id === row.automation.id),
}));

const renameAutomation = fn();
const duplicateAutomation = fn();
const deleteAutomation = fn();

/** The list as its page shows it, for someone who manages the bot's automations unless `props` say otherwise. */
function ListPreview(props: Partial<ListViewProps>) {
	const [queries] = useState(
		() => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
	);
	return (
		<QueryClientProvider client={queries}>
			<div className="flex h-screen min-w-0">
				<AutomationListView owner={owner} automations={shown} {...props} />
			</div>
		</QueryClientProvider>
	);
}

/**
 * The bot's automations, with when they run, what they do and why one failed.
 * Tab goes from the filter through New automation to each link and its menu.
 */
export const List = meta.story({
	render: () => <StoryApp path={listPath} />,
	play: async ({ canvas, userEvent }) => {
		const page = within(await canvas.findByRole("region", { name: "Automations" }));
		await expect(await page.findByRole("heading", { level: 1, name: "Automations" })).toBeVisible();
		await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveTextContent(
			`${growthDesk.name}/Automations`,
		);
		const outboundRow = await page.findByRole("link", { name: /^Overnight outbound/ });
		await expect(outboundRow).toHaveAttribute(
			"href",
			expect.stringContaining(`/automations/${outbound.id}`),
		);
		// The instructions and schedule can arrive after the chat list.
		await waitFor(() =>
			expect(outboundRow).toHaveAccessibleDescription(outboundAutomation.instructions),
		);
		await expect(within(outboundRow).getByText("On")).toBeVisible();
		await expect(outboundRow).toHaveTextContent("Daily at 6:00");
		await expect(outboundRow).toHaveTextContent(`Its last run failed ${outboundError}`);
		const renewalRow = page.getByRole("link", { name: /^Renewal reminders/ });
		await expect(within(renewalRow).getByText("Paused")).toBeVisible();
		await expect(renewalRow).toHaveTextContent("Daily at 6:00");
		for (const row of page.getAllByRole("listitem", { name: /.+/ })) {
			const link = within(row).getByRole("link");
			const mark = row.querySelector("svg");
			if (!mark) throw new Error("Missing the automation's mark");
			await expect(link).toContainElement(mark);
			await expect(hitAtCenter(mark)?.closest("a")).toBe(link);
			const actions = within(row).getByRole("button", { name: /^Automation actions for / });
			await expect(hitAtCenter(actions)?.closest("button")).toBe(actions);
		}
		const create = page.getByRole("link", { name: "New automation" });
		await expect(create).toHaveAttribute("href", expect.stringContaining("/automations/new"));
		await userEvent.click(page.getByRole("searchbox", { name: "Filter automations" }));
		await userEvent.tab();
		await expect(create).toHaveFocus();
		await userEvent.tab();
		await expect(outboundRow).toHaveFocus();
		await userEvent.tab();
		await expect(
			page.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		).toHaveFocus();
	},
});

/** Filter by name, in the list's order. Escape clears the filter. */
export const FilterAutomations = meta.story({
	render: () => <ListPreview />,
	play: async ({ canvas, userEvent }) => {
		const filter = canvas.getByRole("searchbox", { name: "Filter automations" });
		const rows = () => canvas.getAllByRole("listitem", { name: /.+/ });
		// Both match, Renewal reminders better, and still by name.
		await userEvent.type(filter, "r");
		await waitFor(() => expect(rows()).toHaveLength(2));
		const [first, second] = rows();
		await expect(first).toHaveTextContent("Overnight outbound");
		await expect(second).toHaveTextContent("Renewal reminders");
		await userEvent.clear(filter);
		await userEvent.type(filter, "renew");
		await waitFor(() => expect(rows()).toHaveLength(1));
		await expect(rows()[0]).toHaveTextContent("Renewal reminders");
		await userEvent.clear(filter);
		await userEvent.type(filter, "outbound");
		await waitFor(() => expect(rows()).toHaveLength(1));
		await expect(rows()[0]).toHaveTextContent("Overnight outbound");
		await userEvent.keyboard("{Escape}");
		await expect(filter).toHaveValue("");
		await expect(filter).toHaveFocus();
		await waitFor(() => expect(rows()).toHaveLength(2));
	},
});

/** An empty result names the filter in place of the list. */
export const FilterWithNoMatches = meta.story({
	render: () => <ListPreview />,
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(canvas.getByRole("searchbox", { name: "Filter automations" }), "budget");
		await expect(await canvas.findByRole("status")).toHaveTextContent(
			"No automations match “budget”",
		);
		await expect(canvas.queryByRole("listitem", { name: /.+/ })).toBeNull();
	},
});

/** An automation whose feed mentions you in a message you haven't read stands out by its name. */
export const MentionsYou = meta.story({
	render: () => (
		<ListPreview
			automations={shown.map((row) =>
				row.automation.id === renewals.id ? { ...row, mentionsYou: true } : row,
			)}
		/>
	),
	play: async ({ canvas }) => {
		await expect(
			canvas.getByRole("link", { name: /^Renewal reminders ?, mentions you/ }),
		).toBeVisible();
		await expect(
			canvas.getByRole("link", { name: /^Overnight outbound/ }),
		).not.toHaveAccessibleName(/mentions you/);
	},
});

/** While a copy of one is made, its Duplicate waits for it, and the others' don't. */
export const Duplicating = meta.story({
	args: { onDuplicate: fn(() => new Promise<never>(() => undefined)) },
	render: ({ onDuplicate }) => (
		<ListPreview
			renameAutomation={renameAutomation}
			duplicateAutomation={onDuplicate}
			deleteAutomation={deleteAutomation}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		const duplicateFrom = async (name: string) => {
			await userEvent.click(canvas.getByRole("button", { name: `Automation actions for ${name}` }));
			return screen.findByRole("menuitem", { name: "Duplicate" });
		};
		await userEvent.click(await duplicateFrom("Overnight outbound"));
		await expect(args.onDuplicate).toHaveBeenCalledWith(outboundAutomation);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		await expect(await duplicateFrom("Overnight outbound")).toHaveAttribute(
			"aria-disabled",
			"true",
		);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		await expect(await duplicateFrom("Renewal reminders")).not.toHaveAttribute(
			"aria-disabled",
			"true",
		);
	},
});

const nameTaken = "An automation with that name already exists";

/** A copy that couldn't be made says why under the automation it was made from. */
export const DuplicateFailed = meta.story({
	args: {
		onDuplicate: fn(() =>
			Promise.reject(
				new Conflict({ message: userText`An automation with that name already exists` }),
			),
		),
	},
	render: ({ onDuplicate }) => (
		<ListPreview
			renameAutomation={renameAutomation}
			duplicateAutomation={onDuplicate}
			deleteAutomation={deleteAutomation}
		/>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
		const row = within(canvas.getByRole("listitem", { name: "Overnight outbound" }));
		const alert = await row.findByRole("alert");
		await expect(alert).toHaveTextContent(nameTaken);
		await expect(row.getByRole("link")).not.toContainElement(alert);
		const other = within(canvas.getByRole("listitem", { name: "Renewal reminders" }));
		await expect(other.queryByRole("alert")).toBeNull();
	},
});

/** Wait for the list to load before placing New automation in the toolbar or in the empty state. */
export const Loading = meta.story({
	render: () => <ListPreview automations={undefined} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("status", { name: "Loading automations" })).toBeVisible();
		await expect(canvas.queryByRole("link", { name: "New automation" })).toBeNull();
		await expect(canvas.queryByRole("searchbox", { name: "Filter automations" })).toBeNull();
	},
});

/** New automation is still available if the list fails to load. */
export const LoadFailed = meta.story({
	render: () => <ListPreview automations={undefined} isError />,
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("alert")).toHaveTextContent("Couldn't load the automations");
		await expect(canvas.getByRole("link", { name: "New automation" })).toBeVisible();
	},
});

const longName = "Renewal reminders for the three largest accounts before the end of the quarter";
const unbrokenName = "OvernightOutboundForEveryRegionAndEveryCampaign";

/** Long names and unbroken ones wrap clear of the row's ⋯ on a phone. */
export const LongNamesOnAPhone = meta.story({
	render: () => (
		<ListPreview
			automations={shown.map((row) => ({
				...row,
				automation: {
					...row.automation,
					name: row.automation.id === renewals.id ? longName : unbrokenName,
				},
			}))}
			renameAutomation={renameAutomation}
			duplicateAutomation={duplicateAutomation}
			deleteAutomation={deleteAutomation}
		/>
	),
	globals: { viewport: { value: "mobile1" } },
	play: async ({ canvas }) => {
		for (const longOne of [longName, unbrokenName]) {
			const name = canvas.getByText(longOne);
			const actions = canvas.getByRole("button", { name: `Automation actions for ${longOne}` });
			await expect(name.scrollWidth).toBeLessThanOrEqual(name.clientWidth);
			await expect(name.scrollHeight).toBeLessThanOrEqual(name.clientHeight);
			await expect(name.getBoundingClientRect().right).toBeLessThanOrEqual(
				actions.getBoundingClientRect().left,
			);
		}
		for (const row of canvas.getAllByRole("listitem", { name: /.+/ })) {
			await expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
		}
	},
});

/**
 * Someone who manages the bot's automations renames one from its row, in a
 * dialog that starts with its name and saves once the name changes.
 */
export const RenameFromTheList = meta.story({
	args: { onRename: fn() },
	render: ({ onRename }) => (
		<ListPreview
			renameAutomation={onRename}
			duplicateAutomation={duplicateAutomation}
			deleteAutomation={deleteAutomation}
		/>
	),
	play: async ({ args, canvas, userEvent }) => {
		const actions = canvas.getByRole("button", {
			name: "Automation actions for Overnight outbound",
		});
		await userEvent.hover(actions);
		await waitFor(() => expect(screen.getByText("Automation actions")).toBeVisible());
		await userEvent.click(actions);
		await screen.findByRole("menu", { name: "Automation actions" });
		await expect(screen.getAllByRole("menuitem").map((item) => item.textContent?.trim())).toEqual([
			"Rename automation",
			"Duplicate",
			"Delete",
		]);
		await userEvent.click(screen.getByRole("menuitem", { name: "Rename automation" }));
		await screen.findByRole("dialog", { name: "Rename automation" });
		await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		await expect(args.onRename).not.toHaveBeenCalled();

		await userEvent.click(actions);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Rename automation" }));
		await screen.findByRole("dialog", { name: "Rename automation" });
		const name = screen.getByRole("textbox", { name: "Name" });
		await expect(name).toHaveValue("Overnight outbound");
		const save = screen.getByRole("button", { name: "Save" });
		await expect(save).toBeDisabled();
		await userEvent.clear(name);
		await userEvent.type(name, "Overnight leads");
		await userEvent.click(save);
		await expect(args.onRename).toHaveBeenCalledWith(outbound.id, "Overnight leads");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	},
});

/** A rename that fails is said in the dialog, which stays open to try again. */
export const RenameFailed = meta.story({
	args: {
		onRename: fn(() =>
			Promise.reject(
				new Conflict({ message: userText`An automation with that name already exists` }),
			),
		),
	},
	render: ({ onRename }) => <ListPreview renameAutomation={onRename} />,
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Rename automation" }));
		await screen.findByRole("dialog", { name: "Rename automation" });
		const name = screen.getByRole("textbox", { name: "Name" });
		await userEvent.type(name, " draft");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));
		await expect(args.onRename).toHaveBeenCalledWith(outbound.id, "Overnight outbound draft");
		const failure = await screen.findByRole("alert");
		await expect(failure).toHaveTextContent("Couldn't rename the automation");
		await expect(failure).toHaveTextContent(nameTaken);
		await expect(name).toHaveValue("Overnight outbound draft");
	},
});

/** While a rename saves, the dialog waits for it and can't be closed. */
export const Renaming = meta.story({
	args: { onRename: fn(() => new Promise<never>(() => undefined)) },
	render: ({ onRename }) => <ListPreview renameAutomation={onRename} />,
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Rename automation" }));
		const dialog = await screen.findByRole("dialog", { name: "Rename automation" });
		await waitFor(() => expect(dialog).toBeVisible());
		const form = within(dialog);
		await userEvent.type(form.getByRole("textbox", { name: "Name" }), " draft");
		await userEvent.click(form.getByRole("button", { name: "Save" }));
		await expect(args.onRename).toHaveBeenCalledWith(outbound.id, "Overnight outbound draft");
		await expect(form.getByRole("button", { name: "Save" })).toBeDisabled();
		await expect(form.getByRole("button", { name: /^(Cancel|Close)$/ })).toBeDisabled();
		await userEvent.keyboard("{Escape}");
		await expect(dialog).toBeVisible();
	},
});

/**
 * A rename that leaves the filter matching nothing closes its dialog as any
 * other does, rather than with the row it was opened from.
 */
export const RenameOutOfTheFilter = meta.story({
	render: function RenamedList() {
		const [rows, setRows] = useState(shown);
		return (
			<ListPreview
				automations={rows}
				renameAutomation={async (automationId, name) =>
					setRows((current) =>
						current.map((row) =>
							row.automation.id === automationId
								? { ...row, automation: { ...row.automation, name } }
								: row,
						),
					)
				}
			/>
		);
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.type(canvas.getByRole("searchbox", { name: "Filter automations" }), "outbound");
		await waitFor(() => expect(canvas.getAllByRole("listitem", { name: /.+/ })).toHaveLength(1));
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Rename automation" }));
		await screen.findByRole("dialog", { name: "Rename automation" });
		const name = screen.getByRole("textbox", { name: "Name" });
		await userEvent.clear(name);
		await userEvent.type(name, "Morning leads");
		await userEvent.click(screen.getByRole("button", { name: "Save" }));
		await expect(await canvas.findByRole("status")).toHaveTextContent(
			"No automations match “outbound”",
		);
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	},
});

/** Deleting an automation from its row asks first. */
export const DeleteFromTheList = meta.story({
	args: { onDelete: fn() },
	render: ({ onDelete }) => <ListPreview deleteAutomation={onDelete} />,
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		await screen.findByRole("dialog", { name: "Delete Overnight outbound?" });
		await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
		await userEvent.click(screen.getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalledWith(outbound.id);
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
	render: ({ onDelete }) => <ListPreview deleteAutomation={onDelete} />,
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		await screen.findByRole("dialog", { name: "Delete Overnight outbound?" });
		await userEvent.click(screen.getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalledWith(outbound.id);
		await expect(await screen.findByRole("alert")).toHaveTextContent(
			"You aren't allowed to do that here",
		);
	},
});

/** While an automation is deleted, the dialog waits for it and can't be closed. */
export const Deleting = meta.story({
	args: { onDelete: fn(() => new Promise<never>(() => undefined)) },
	render: ({ onDelete }) => <ListPreview deleteAutomation={onDelete} />,
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		const dialog = await screen.findByRole("dialog", { name: "Delete Overnight outbound?" });
		// Once it has opened, which it fades in to do.
		await waitFor(() => expect(dialog).toBeVisible());
		await userEvent.click(screen.getByRole("button", { name: "Delete" }));
		await expect(args.onDelete).toHaveBeenCalledWith(outbound.id);
		await expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
		await expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
		await userEvent.keyboard("{Escape}");
		await expect(dialog).toBeVisible();
	},
});

/** Duplicate makes a copy of the automation as it is set up, and closes the menu. */
export const Duplicate = meta.story({
	args: { onDuplicate: fn() },
	render: ({ onDuplicate }) => <ListPreview duplicateAutomation={onDuplicate} />,
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(
			canvas.getByRole("button", { name: "Automation actions for Overnight outbound" }),
		);
		await userEvent.click(await screen.findByRole("menuitem", { name: "Duplicate" }));
		await expect(args.onDuplicate).toHaveBeenCalledWith(outboundAutomation);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
	},
});

/** On a phone the list is the page, until an automation is chosen, and each row has its ⋯. */
export const Phone = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	render: () => <StoryApp path={listPath} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("link", { name: /^Renewal reminders/ })).toBeVisible();
		await expect(
			await canvas.findByRole("button", { name: "Automation actions for Renewal reminders" }),
		).toBeVisible();
	},
});

const botWithNonePath = `/${storyWorkspace.slug}/bots/${leadResearcher.handle}/automations`;

/** A bot that runs no automations yet says what one is, and New automation opens the form, for someone who may. */
export const BotWithNone = meta.story({
	render: () => <StoryApp path={botWithNonePath} />,
	play: async ({ canvas, userEvent }) => {
		await expect(
			await canvas.findByText(`No automations for ${leadResearcher.name} yet`),
		).toBeVisible();
		await userEvent.click(canvas.getByRole("link", { name: "New automation" }));
		await expect(
			await canvas.findByRole("heading", { level: 1, name: "New automation" }),
		).toBeVisible();
		await expect(canvas.getByRole("button", { name: "Create automation" })).toBeVisible();
	},
});

/** Somebody who may not manage the bot's automations is sent to someone who may, as a bot makes them only for them. */
export const BotWithNoneAsAnEditor = meta.story({
	beforeEach({ msw }) {
		// A bot's automations are its default project's, so whether they may be managed is the bot's.
		const asEditor = storyBots.map((bot) => ({
			...bot,
			permissions: {
				...bot.permissions,
				resources: {
					...bot.permissions.resources,
					manageAutomations: false,
					pauseAutomations: false,
				},
			},
		}));
		msw.use(...appHandlers({ role: "editor", bots: asEditor }));
	},
	render: () => <StoryApp path={botWithNonePath} />,
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByText(`No automations for ${leadResearcher.name} yet`),
		).toBeVisible();
		await expect(canvas.queryByRole("link", { name: "New automation" })).toBeNull();
	},
});

/**
 * Beside a chat with the bot, as its computer opens: its automations, each
 * with its ⋯, then one of them in their place, its runs and all, and the Back
 * before its name to the list, with that chat in view throughout.
 */
export const BesideTheBotChat = meta.story({
	render: () => <StoryApp path={`${chatPath(growthDesk)}?automations=all`} />,
	play: async ({ canvas, userEvent }) => {
		const automations = await canvas.findByRole("region", {
			name: `${growthDesk.name}'s automations`,
		});
		const actions = await within(automations).findByRole("button", {
			name: "Automation actions for Overnight outbound",
		});
		await expect(hitAtCenter(actions)?.closest("button")).toBe(actions);
		await userEvent.click(
			await within(automations).findByRole("link", { name: /^Overnight outbound/ }),
		);
		// Its runs, in its automation feed beside the bot's chat.
		await waitFor(() =>
			expect(
				canvas
					.getAllByRole("log", { name: "Chat messages" })
					.some((log) => log.textContent?.includes("Queued 41 leads. Three replied overnight")),
			).toBe(true),
		);
		await userEvent.click(
			canvas.getByRole("button", { name: `Back to ${growthDesk.name}'s automations` }),
		);
		await expect(
			await canvas.findByRole("region", { name: `${growthDesk.name}'s automations` }),
		).toBeVisible();
		await expect(
			canvas.getByRole("heading", { name: storyChatFor(growthDesk).title, level: 1 }),
		).toBeVisible();
	},
});
