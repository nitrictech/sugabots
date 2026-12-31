import type { Run } from "@sugabots/contracts";
import { HttpResponse, http } from "msw";
import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { draftKey } from "@/lib/chat-draft.ts";
import {
	accountManager,
	growthDesk,
	leadResearcher,
	revenue,
	storyBots,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	chatPath,
	StoryApp,
	storyMember,
	storyMessage,
	storyProjectChatDetails,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

/*
 * The foot of a chat: the composer, saying whom a message goes to, and under
 * it which bots will reply. While a bot that must reply has no model, it says
 * so and holds Send.
 */

const meta = preview.meta({
	title: "Product/Chat Footer",
	parameters: { layout: "fullscreen" },
});

/** ToABot is a bot's own chat: the composer names the chat, and Send waits for a message. */
export const ToABot = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas, userEvent }) => {
		const composer = await canvas.findByRole("textbox", { name: /^Message / });
		await expect(composer).toHaveAccessibleDescription("Private chat");
		await userEvent.type(composer, "Draft the pricing replies");
		await expect(composer).toHaveTextContent("Draft the pricing replies");
	},
});

/** BotWithoutAModel is a chat whose bot has no model yet: the composer says how to choose one. */
export const BotWithoutAModel = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...appHandlers({
				bots: storyBots.map((bot) => (bot.id === growthDesk.id ? { ...bot, model: null } : bot)),
			}),
		);
	},
	render: () => <StoryApp path={chatPath(growthDesk)} />,
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("link", { name: "Choose a model" })).toBeVisible();
	},
});

/** InAProject is a project's chat, where a message goes to the project's default bot unless it names others. */
export const InAProject = meta.story({
	beforeEach({ msw }) {
		msw.use(...appHandlers());
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${storyProjectChatFor(revenue).id}`}
		/>
	),
	play: async ({ canvas }) => {
		await expect(
			await canvas.findByRole("textbox", { name: /^Message / }),
		).toHaveAccessibleDescription("Shared with Revenue");
	},
});

const feedId = "0199a3a0-0000-7000-8000-000000000b10";
const report = {
	...storyMessage({
		id: "b1",
		chatId: feedId,
		by: accountManager,
		text: "Six leads replied this week. Two asked for pricing.",
		at: "2026-09-18T06:04:00.000Z",
	}),
	automationResultOf: {
		runId: "0199a3a0-0000-7000-8000-000000000b11",
		chatId: "0199a3a0-0000-7000-8000-000000000b12",
		automationId: "0199a3a0-0000-7000-8000-000000000b13",
		automationName: "Weekly outreach",
	},
};

/** A member can stop a run before a bot has started replying. */
export const QueuedRun = meta.story({
	beforeEach({ msw }) {
		const { runId, chatId, automationId, automationName } = report.automationResultOf;
		const details = storyProjectChatDetails(revenue, storyBots);
		const at = report.createdAt;
		let run: Run = {
			id: runId,
			chatId,
			automationId,
			automationName,
			workspaceId: revenue.workspaceId,
			botId: accountManager.id,
			rootChatId: feedId,
			instructions: "Summarize this week's replies and flag pricing questions.",
			trigger: { kind: "routine", scheduledAt: at, acceptedAt: at },
			state: "queued",
			posted: false,
			acceptedAt: at,
			error: null,
			startedAt: null,
			finishedAt: null,
			resolvedAt: null,
		};
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/chats/${chatId}`, () =>
				HttpResponse.json({
					...details,
					chat: {
						...details.chat,
						id: chatId,
						rootChatId: feedId,
						kind: "run",
						title: automationName,
					},
					automationRun: run,
				}),
			),
			http.post(`${import.meta.env.VITE_API_URL}/projects/${revenue.id}/runs/${runId}/stop`, () => {
				run = { ...run, state: "cancelled", finishedAt: at };
				return new HttpResponse(null, { status: 202 });
			}),
			...appHandlers(),
		);
	},
	render: () => (
		<StoryApp
			path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${report.automationResultOf.chatId}`}
		/>
	),
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("button", { name: "Stop run" })).toBeEnabled();
	},
});

function feedHandlers(bots = [...storyBots]) {
	// Both stories open the same feed, which remembers unsent replies across visits.
	localStorage.removeItem(draftKey(storyMember.id, feedId));
	localStorage.removeItem(`sugabots-draft-reply:${storyMember.id}:${feedId}`);
	const details = storyProjectChatDetails(revenue, bots, [report]);
	const chatUrl = `${import.meta.env.VITE_API_URL}/chats/${feedId}`;
	const automation = {
		id: report.automationResultOf.automationId,
		projectId: revenue.id,
		targetBotId: leadResearcher.id,
		state: "enabled",
		pausedAfterFailures: false,
	};
	const title = report.automationResultOf.automationName;
	return [
		http.get(chatUrl, () =>
			HttpResponse.json({
				...details,
				chat: { ...details.chat, id: feedId, rootChatId: feedId, kind: "automation_feed", title },
				automation: { ...automation, failed: false },
			}),
		),
		http.get(`${chatUrl}/messages`, () =>
			HttpResponse.json({ items: [{ kind: "message", message: report }], nextCursor: null }),
		),
		http.get(`${import.meta.env.VITE_API_URL}/projects/${revenue.id}/automations`, () =>
			HttpResponse.json([
				{
					...automation,
					workspaceId: revenue.workspaceId,
					name: title,
					instructions: "Summarize this week's replies and flag pricing questions.",
					triggers: [],
					createdById: null,
					createdAt: report.createdAt,
					updatedAt: report.createdAt,
				},
			]),
		),
		...appHandlers({ bots }),
	];
}

/** New questions go to the current target. A reply goes to the bot that posted the report. */
export const ReplyToAReport = meta.story({
	beforeEach({ msw }) {
		msw.use(...feedHandlers());
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/${feedId}`} />,
	play: async ({ canvas, userEvent }) => {
		await canvas.findByRole("textbox", {
			name: `Message ${leadResearcher.name} about this automation`,
		});
		await userEvent.click(await canvas.findByRole("button", { name: "Reply" }));
		await expect(await canvas.findByText(`${accountManager.name} will reply here.`)).toBeVisible();
	},
});

/** The author no longer has a model. The member can still post the reply in the feed. */
export const UnavailableReportAuthor = meta.story({
	beforeEach({ msw }) {
		msw.use(
			...feedHandlers(
				storyBots.map((bot) => (bot.id === accountManager.id ? { ...bot, model: null } : bot)),
			),
		);
	},
	render: ReplyToAReport.input.render,
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: "Reply" }));
		await expect(await canvas.findByText(/original bot is unavailable/)).toBeVisible();
		await userEvent.type(canvas.getByRole("textbox"), "I followed up on both quotes.");
		await expect(canvas.getByRole("button", { name: "Send message" })).toBeEnabled();
	},
});
