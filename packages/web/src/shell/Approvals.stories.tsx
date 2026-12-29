import type {
	AnsweredApproval,
	ApprovalRequest,
	ToolCallPart,
	WorkspaceApprovals,
} from "@sugabots/contracts";
import { delay, HttpResponse, http } from "msw";
import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { storyApproval } from "@/shell/approval-story.test-support.ts";
import { engineering, linearHandler, revenue } from "@/shell/story-fixtures.test-support.ts";
import { appHandlers, StoryApp, storyWorkspace } from "@/story-app.test-support.tsx";

/*
 * Every approval across the workspace, opened from the sidebar: what waits on
 * you, each answerable here, and the latest answered.
 */

const API = import.meta.env.VITE_API_URL as string;
const approvalsUrl = `${API}/workspaces/:workspace/chats/approvals`;

function request(id: string, tool: string, approval: ToolCallPart["approval"]) {
	return storyApproval({
		type: "tool_call",
		id: `0199a3a0-0000-7000-8000-0000000007${id}`,
		tool,
		input: {
			customer: "Acme Retail",
			plan: "Annual tier",
			discount: "25%, over the 20% cap",
			total: "$43,200 a year",
		},
		output: null,
		status: approval?.status === "pending" ? "awaiting_approval" : "completed",
		error: null,
		atOffset: 0,
		startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
		finishedAt: null,
		approval,
	});
}

function answered(
	id: string,
	tool: string,
	answer: Exclude<AnsweredApproval["answer"], { status: "closed" }>,
): AnsweredApproval {
	return { ...request(id, tool, { ...answer, id: "approval-1", approvers: "chat" }), answer };
}

const approvals: WorkspaceApprovals = {
	waiting: [
		request("01", "stripe__send_quote", {
			id: "approval-1",
			status: "pending",
			approvers: "chat",
			decidedByName: null,
			decidedAt: null,
		}),
	],
	answered: [
		answered("02", "gmail__send_email", {
			status: "allowed",
			decidedByName: "Rowan Ellis",
			decidedAt: new Date(Date.now() - 60 * 60_000).toISOString(),
		}),
		answered("03", "hubspot__delete_deal", {
			status: "denied",
			decidedByName: "Rowan Ellis",
			decidedAt: new Date(Date.now() - 2 * 60 * 60_000).toISOString(),
		}),
	],
};

const attention = http.get(`${API}/workspaces/:workspace/chats/attention`, () =>
	HttpResponse.json({ waitingApprovals: approvals.waiting.length, unreadForYou: 7 }),
);

const meta = preview.meta({
	title: "Views/Approvals",
	tags: ["ai-generated"],
	parameters: { layout: "fullscreen" },
	beforeEach({ msw }) {
		msw.use(
			http.get(approvalsUrl, () => HttpResponse.json(approvals)),
			...appHandlers(),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/approvals`} />,
});

/**
 * A request waiting on you, as a card with the request and Allow and Deny;
 * under it, the ones resolved, each with which way it went.
 */
export const Default = meta.story({
	beforeEach({ msw }) {
		msw.use(attention);
	},
	play: async ({ canvas }) => {
		const link = await canvas.findByRole("link", { name: /1 waiting on you/ });
		await expect(link).toHaveAttribute("aria-current", "page");
		const card = await canvas.findByRole("article", { name: /Send quote/ });
		await expect(card).toHaveTextContent("Acme Retail");
		await expect(within(card).getByText("Stripe")).toBeVisible();
		await expect(within(card).getByRole("button", { name: /^Allow/ })).toBeVisible();
		await expect(within(card).getByRole("button", { name: /^Deny/ })).toBeVisible();
		await expect(canvas.getByRole("link", { name: /Delete deal/ })).toHaveTextContent("Denied");
		await expect(
			within(canvas.getByRole("link", { name: /Delete deal/ })).getByText("Hubspot"),
		).toBeVisible();
	},
});

/** The Manager sees who asked and who would get access, without any chat content. */
export const ProjectAccess = meta.story({
	beforeEach({ msw }) {
		const access = {
			id: "0199a3a0-0000-7000-8000-000000000712",
			projectId: revenue.id,
			projectName: revenue.name,
			projectSlug: revenue.slug,
			requestedBy: "Sam Rose",
			kind: "member",
			name: "Rae Park",
			handle: "rae",
		} as const;
		const bot = {
			...access,
			id: "0199a3a0-0000-7000-8000-000000000713",
			kind: "bot",
			name: linearHandler.name,
			handle: linearHandler.handle,
		} as const;
		let pending = true;
		msw.use(
			http.get(`${API}/workspaces/:workspace/chats/attention`, () =>
				HttpResponse.json({ waitingApprovals: pending ? 2 : 1, unreadForYou: 0 }),
			),
			http.get(approvalsUrl, () =>
				HttpResponse.json({
					waiting: [],
					answered: [],
					accessRequests: pending ? [bot, access] : [access],
				} satisfies WorkspaceApprovals),
			),
			http.post(`${API}/projects/${revenue.id}/access-requests/${bot.id}`, async ({ request }) => {
				await expect(request.json()).resolves.toEqual({ decision: "deny" });
				pending = false;
				return new HttpResponse(null, { status: 204 });
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const bot = await canvas.findByRole("article", { name: "Add Linear Handler to Revenue?" });
		await userEvent.click(within(bot).getByRole("button", { name: "Deny" }));
		await waitFor(() => expect(bot).not.toBeInTheDocument());
		const member = within(canvas.getByRole("article", { name: "Add Rae Park to Revenue?" }));
		await expect(member.getByRole("link")).toHaveAttribute(
			"href",
			`/${storyWorkspace.slug}/projects/${revenue.slug}`,
		);
		await expect(member.getByRole("button", { name: "Approve" })).toBeEnabled();
	},
});

/** The first message stays in its project and needs its own approval after the bot joins. */
export const MissingProjectBot = meta.story({
	beforeEach({ msw }) {
		const proposal = request("13", "start_chat", {
			id: "approval-1",
			status: "pending",
			approvers: "chat",
			decidedByName: null,
			decidedAt: null,
			briefDestination: {
				botName: linearHandler.name,
				projectName: revenue.name,
				projectBot: { projectId: revenue.id, botId: linearHandler.id },
			},
		});
		const call = {
			...proposal.call,
			input: {
				title: "Review the renewal",
				with: `@${linearHandler.handle}`,
				brief: "Check the outstanding issues before renewal.",
			},
		};
		let added = false;
		msw.use(
			attention,
			http.get(approvalsUrl, () =>
				HttpResponse.json({ waiting: [{ ...proposal, call }], answered: [] }),
			),
			http.get(`${API}/projects/${revenue.id}/bots`, () =>
				HttpResponse.json(added ? [linearHandler] : []),
			),
			http.post(`${API}/projects/${revenue.id}/bots`, () => {
				added = true;
				return new HttpResponse(null, { status: 204 });
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const add = await canvas.findByRole("button", { name: "Add Linear Handler to Revenue" });
		await expect(canvas.getByText("Starts a chat with Linear Handler in Revenue")).toBeVisible();
		await expect(canvas.getByText("Check the outstanding issues before renewal.")).toBeVisible();
		await expect(canvas.queryByRole("button", { name: /^Allow/ })).toBeNull();
		await userEvent.click(add);
		await expect(await canvas.findByRole("button", { name: /^Allow/ })).toBeEnabled();
	},
});

/** The bell beside a project opens the workspace's approvals, including requests from elsewhere. */
export const ProjectSidebar = meta.story({
	globals: { viewport: { value: "desktop", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(attention);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${engineering.slug}/new`} />,
	play: async ({ canvas }) => {
		await canvas.findByRole("navigation", { name: "Projects and bots" });
		const bell = await canvas.findByRole("link", { name: "Approvals 1 waiting on you" });
		await expect(bell).toHaveAttribute("href", `/${storyWorkspace.slug}/approvals`);
	},
});

/** A new approval for the same tool call can be answered as soon as it arrives. */
export const ReplacementRequest = meta.story({
	beforeEach({ msw }) {
		let waiting = approvals.waiting;
		msw.use(
			http.get(approvalsUrl, () => HttpResponse.json({ ...approvals, waiting })),
			http.post(`${API}/tool-calls/:toolCallId/approval`, async ({ request: decision }) => {
				await expect(decision.json()).resolves.toEqual({
					approvalId: "approval-1",
					decision: "allow_once",
				});
				const replacement = request("01", "stripe__send_quote", {
					id: "approval-2",
					status: "pending",
					approvers: "chat",
					decidedByName: null,
					decidedAt: null,
				});
				waiting = [
					{ ...replacement, call: { ...replacement.call, input: { customer: "Northwind" } } },
				];
				return new HttpResponse(null, { status: 202 });
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const card = within(await canvas.findByRole("article", { name: /Send quote/ }));
		await userEvent.click(card.getByRole("button", { name: /^Allow/ }));
		await expect(await card.findByText("Northwind")).toBeVisible();
		await expect(card.getByRole("button", { name: /^Allow/ })).toBeEnabled();
		await expect(card.getByRole("button", { name: /^Deny/ })).toBeEnabled();
	},
});

/** A request opened in full: every field in a table, Allow and Deny, and its chat. */
export const Opened = meta.story({
	render: () => (
		<StoryApp path={`/${storyWorkspace.slug}/approvals/0199a3a0-0000-7000-8000-000000000701`} />
	),
	play: async ({ canvas }) => {
		const page = await canvas.findByRole("article", {
			name: "Approval request: Send quote in Stripe",
		});
		await expect(page).toHaveTextContent("Acme Retail");
		// The link waits for the projects and bots too, which can answer after the request.
		await expect(await canvas.findByRole("link", { name: "Open chat" })).toBeInTheDocument();
	},
});

/** One already answered, opened from Resolved, which says who answered it and when. */
export const Answered = meta.story({
	render: () => (
		<StoryApp path={`/${storyWorkspace.slug}/approvals/0199a3a0-0000-7000-8000-000000000702`} />
	),
});

/** Nothing waiting: it says so, and still lists what was resolved. */
export const Clear = meta.story({
	beforeEach({ msw }) {
		msw.use(http.get(approvalsUrl, () => HttpResponse.json({ ...approvals, waiting: [] })));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText(/^Nothing waiting/)).toBeVisible();
		await expect(canvas.getByRole("link", { name: /Send email/ })).toHaveTextContent("Allowed");
	},
});

/** HostRequestOutsideTheChat shows what the computer needs to reach and where it was requested. */
export const HostRequestOutsideTheChat = meta.story({
	beforeEach({ msw }) {
		const pending = request("04", "request_host", {
			id: "approval-1",
			status: "pending",
			approvers: "computer-managers",
			decidedByName: null,
			decidedAt: null,
		});
		const outside: ApprovalRequest = {
			...pending,
			chatId: null,
			rootChatId: null,
			projectName: revenue.name,
			call: { ...pending.call, input: { host: "api.acme.example" } },
		};
		msw.use(
			http.get(approvalsUrl, () =>
				HttpResponse.json({ waiting: [outside], answered: [] } satisfies WorkspaceApprovals),
			),
		);
	},
	play: async ({ canvas }) => {
		const card = within(await canvas.findByRole("article", { name: "Growth Desk: Request host" }));
		await expect(
			card.getByText(/Growth Desk wants the project's computer to reach a new host/),
		).toBeVisible();
		await expect(card.getByText("api.acme.example")).toBeVisible();
	},
});

/** A new workspace where no bot has asked for approval yet. */
export const Empty = meta.story({
	beforeEach({ msw }) {
		msw.use(http.get(approvalsUrl, () => HttpResponse.json({ waiting: [], answered: [] })));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Nothing waiting on you")).toBeVisible();
		await expect(canvas.queryByRole("heading", { name: "Resolved" })).toBeNull();
	},
});

export const Loading = meta.story({
	beforeEach({ msw }) {
		msw.use(http.get(approvalsUrl, () => delay("infinite")));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("status", { name: "Loading approvals" })).toBeVisible();
	},
});

/** The first load and its automatic retry fail, then the member can try again. */
export const LoadError = meta.story({
	beforeEach({ msw }) {
		let requests = 0;
		msw.use(
			http.get(approvalsUrl, () =>
				++requests <= 2 ? HttpResponse.error() : HttpResponse.json(approvals),
			),
		);
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("alert")).toHaveTextContent("Couldn't load approvals");
		await expect(canvas.getByRole("button", { name: "Try again" })).toBeEnabled();
	},
});

/** Long names and the reason a request closed must be readable on a phone. */
export const LongNames = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		const pending = request("05", "stripe__send_quote", {
			id: "approval-5",
			status: "pending",
			approvers: "chat",
			decidedByName: null,
			decidedAt: null,
		});
		const bot = { ...pending.bot, name: "EnterpriseCustomerRenewalsAndPartnerships" };
		const decided = answered("06", "stripe__update_customer_subscription", {
			status: "allowed",
			decidedByName: "Rowan Ellis",
			decidedAt: "2026-09-18T09:05:00.000Z",
		});
		const closed = request("07", "stripe__send_invoice", {
			id: "approval-7",
			status: "denied",
			approvers: "chat",
			decidedByName: null,
			decidedAt: null,
			closedBecause: "automationRunEnded",
		});
		const list: WorkspaceApprovals = {
			waiting: [{ ...pending, bot }],
			answered: [
				{ ...decided, bot },
				{
					...closed,
					call: { ...closed.call, status: "failed" },
					answer: { status: "closed", closedAt: "2026-09-18T09:00:00.000Z" },
				},
			],
		};
		msw.use(http.get(approvalsUrl, () => HttpResponse.json(list)));
	},
	play: async ({ canvas }) => {
		const card = await canvas.findByRole("article", { name: /Send quote/ });
		await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
		const action = canvas.getByText("Update customer subscription");
		await expect(action.scrollWidth).toBeLessThanOrEqual(action.clientWidth);
		await expect(canvas.getByRole("link", { name: /Send invoice/ })).toHaveTextContent(
			"The automation run ended.",
		);
	},
});

/** Keyboard navigation continues from the first request revealed by Show more. */
export const OlderRequests = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	beforeEach({ msw }) {
		const history = Array.from({ length: 12 }, (_, index) =>
			answered(String(10 + index), index === 10 ? "gmail__create_draft" : "gmail__send_email", {
				status: "allowed",
				decidedByName: "Rowan Ellis",
				decidedAt: new Date(Date.UTC(2026, 8, 18, 9, 30 - index)).toISOString(),
			}),
		);
		msw.use(http.get(approvalsUrl, () => HttpResponse.json({ waiting: [], answered: history })));
	},
	play: async ({ canvas, userEvent }) => {
		const showMore = await canvas.findByRole("button", { name: "Show 2 more" });
		await expect(canvas.queryByRole("link", { name: /Create draft/ })).toBeNull();
		showMore.focus();
		await userEvent.keyboard("{Enter}");
		const firstOlder = await canvas.findByRole("link", { name: /Create draft/ });
		await expect(firstOlder).toHaveFocus();
		const tabs = canvas.queryByRole("navigation", { name: "Tabs" });
		if (tabs) {
			await expect(firstOlder.getBoundingClientRect().bottom).toBeLessThanOrEqual(
				tabs.getBoundingClientRect().top,
			);
		}
	},
});

/** A removed connector still has a readable source beside same-named actions. */
export const UnavailableConnector = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			http.get(approvalsUrl, () =>
				HttpResponse.json({
					waiting: [
						request("80", "acme_wiki__send_quote", {
							id: "approval-80",
							status: "pending",
							approvers: "chat",
							decidedByName: null,
							decidedAt: null,
						}),
					],
					answered: [
						answered("81", "acme_wiki__send_quote", {
							status: "denied",
							decidedByName: "Sam",
							decidedAt: "2026-09-18T09:05:00.000Z",
						}),
					],
				} satisfies WorkspaceApprovals),
			),
		);
	},
	play: async ({ canvas }) => {
		const card = await canvas.findByRole("article", { name: /Send quote/ });
		await expect(within(card).getByText("Acme wiki")).toBeVisible();
		const resolved = within(canvas.getByRole("list", { name: "Resolved" }));
		await expect(resolved.getByText("Acme wiki")).toBeVisible();
		resolved.getByText("Acme wiki").scrollIntoView({ block: "center" });
		await expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
	},
});
