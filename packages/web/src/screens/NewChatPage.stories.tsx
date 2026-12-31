import { BOT_NAME_MAX_LENGTH } from "@sugabots/contracts";
import { HttpResponse, http } from "msw";
import { expect, fn, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { writeStored } from "@/lib/browser-storage.ts";
import { draftKey } from "@/lib/chat-draft.ts";
import { CHAT_NOT_STARTED } from "@/lib/chats.ts";
import { writeDraftFiles } from "@/lib/draft-files.ts";
import {
	accountManager,
	growthDesk,
	leadResearcher,
	revenue,
} from "@/shell/story-fixtures.test-support.ts";
import {
	appHandlers,
	StoryApp,
	storyChatFor,
	storyMember,
	storyMessage,
	storyWorkspace,
} from "@/story-app.test-support.tsx";

const newBotChatPath = `/${storyWorkspace.slug}/bots/${growthDesk.handle}/new`;
const longDraft = "Please check the customer feedback and group it by theme. ".repeat(12);
const longNamedBots = [leadResearcher, growthDesk, accountManager].map((bot) => ({
	...bot,
	name: bot.name.replaceAll(" ", "").padEnd(BOT_NAME_MAX_LENGTH, "W"),
}));

const meta = preview.meta({
	title: "Views/New Chat Page",
	parameters: { layout: "fullscreen" },
	render: () => <StoryApp path={newBotChatPath} />,
	beforeEach({ msw }) {
		let uploaded = 0;
		msw.use(
			...appHandlers(),
			http.post(
				`${import.meta.env.VITE_API_URL}/projects/:projectId/uploads`,
				async ({ request }) => {
					const url = new URL(request.url);
					const name = url.searchParams.get("name");
					const body = await request.blob();
					if (name === "totals.csv" && (await body.text()) !== "sales,42")
						return new HttpResponse(null, { status: 400 });
					return HttpResponse.json(
						{
							id: `0199a3a0-0000-7000-8000-${String(++uploaded).padStart(12, "0")}`,
							name,
							contentType: url.searchParams.get("type") ?? "application/octet-stream",
							size: body.size,
						},
						{ status: 201 },
					);
				},
			),
			http.delete(
				`${import.meta.env.VITE_API_URL}/projects/:projectId/uploads/:fileId`,
				() => new HttpResponse(null, { status: 204 }),
			),
		);
		return () => {
			for (const id of [growthDesk.defaultProjectId, revenue.id]) {
				const key = draftKey(storyMember.id, `new:${id}`);

				writeDraftFiles(key, []);
				writeStored(key, null);
				writeStored(`${key}:pending`, null);
			}
		};
	},
});

/** NewBotChat shows the empty composer where a member starts a chat with a bot. */
export const NewBotChat = meta.story({
	play: async ({ canvas }) => {
		await expect(await canvas.findByRole("textbox", { name: "Message Growth Desk" })).toBeVisible();
	},
});

/** A late audience and a wrapped model notice leave the heading and message in place. */
export const ProjectParticipantsOnPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	loaders: [() => ({ bots: Promise.withResolvers<void>() })],
	beforeEach({ msw, loaded }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/projects/${revenue.id}/bots`, async () => {
				await loaded.bots.promise;
				return HttpResponse.json([{ ...growthDesk, model: null }, accountManager, leadResearcher]);
			}),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/new`} />,
	play: async ({ canvas, loaded }) => {
		await canvas.findByRole("group", { name: "Loading participants" });
		await document.fonts.ready;
		const heading = canvas.getByRole("heading", { name: "Start a chat in Revenue" });
		const editor = canvas.getByRole("textbox", { name: "Message Revenue" });
		const headingTop = heading.getBoundingClientRect().top;
		const editorTop = editor.getBoundingClientRect().top;
		loaded.bots.resolve();
		await canvas.findByRole("note");
		await expect(await canvas.findByRole("group", { name: /Growth Desk/ })).toBeVisible();
		await expect(Math.abs(heading.getBoundingClientRect().top - headingTop)).toBeLessThanOrEqual(1);
		await expect(Math.abs(editor.getBoundingClientRect().top - editorTop)).toBeLessThanOrEqual(1);
	},
});

/** Above a landscape keyboard the first choice may extend past the bottom of the header. */
export const MentionAboveTheKeyboard = meta.story({
	globals: { viewport: { value: "phoneOnItsSide", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.type(draft, "@");
		document.documentElement.style.setProperty("--visible-height", "175px");
		const bot = await canvas.findByRole("option", { name: /Growth Desk/ });
		await waitFor(() => {
			const { left, width, top, bottom } = bot.getBoundingClientRect();
			expect(bot.contains(document.elementFromPoint(left + width / 2, top + 1))).toBe(true);
			expect(bottom).toBeLessThanOrEqual(draft.getBoundingClientRect().top);
		});
	},
});

/** Switching from Files to New chat keeps the bot's face and name in place. */
export const FromFiles = meta.story({
	beforeEach({ msw }) {
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/projects/:projectId/files`, () =>
				HttpResponse.json([]),
			),
		);
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/bots/${growthDesk.handle}/files`} />,
	play: async ({ canvas, userEvent }) => {
		const page = within(await canvas.findByRole("main"));
		const botPosition = () =>
			page.getByRole("link", { name: growthDesk.name }).getBoundingClientRect();
		await expect(
			await page.findByRole("heading", { level: 1, name: `No files from ${growthDesk.name} yet` }),
		).toBeVisible();
		const { left, top } = botPosition();
		await userEvent.click(await canvas.findByRole("link", { name: "New chat" }));
		await expect(await page.findByRole("heading", { level: 1, name: "New chat" })).toBeVisible();
		await expect(botPosition()).toMatchObject({ left, top });
		await userEvent.click(canvas.getByRole("button", { name: "New chat" }));
		await expect(page.getByRole("textbox")).toHaveFocus();
	},
});

/** A first message can be just a file. Picking, pasting and dropping all add to the same draft. */
export const FirstMessageWithFiles = meta.story({
	play: async ({ canvas, canvasElement, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(canvas.getByRole("button", { name: "Add" }));
		const upload = await within(document.body).findByRole("menuitem", { name: "Upload files" });
		await expect(upload).not.toHaveAttribute("aria-disabled", "true");
		const picker = canvasElement.querySelector<HTMLInputElement>('input[type="file"]');
		if (!picker) throw new Error("The composer has no file picker");
		const opened = fn((event: Event) => event.preventDefault());
		picker.addEventListener("click", opened, { once: true });
		await userEvent.click(upload);
		await expect(opened).toHaveBeenCalledOnce();
		await userEvent.upload(picker, new File(["%PDF"], "brief.pdf", { type: "application/pdf" }));
		await expect(await canvas.findByRole("button", { name: "Remove brief.pdf" })).toBeVisible();
		await waitFor(() => expect(canvas.getByRole("button", { name: "Start chat" })).toBeEnabled());

		const clipboard = new DataTransfer();
		clipboard.items.add(new File(["name,total"], "sales.csv", { type: "text/csv" }));
		draft.dispatchEvent(
			new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: clipboard }),
		);
		const dropped = new DataTransfer();
		dropped.items.add(new File(["Notes"], "notes.txt", { type: "text/plain" }));
		canvas
			.getByText("What do you need help with?")
			.dispatchEvent(
				new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dropped }),
			);
		await expect(await canvas.findByRole("button", { name: "Remove sales.csv" })).toBeVisible();
		await expect(await canvas.findByRole("button", { name: "Remove notes.txt" })).toBeVisible();
		await waitFor(() => expect(canvas.getByRole("button", { name: "Start chat" })).toBeEnabled());
	},
});

/** Reopening after a lost response restores the file and retries the same first message. */
export const RestoredDraft = meta.story({
	beforeEach({ msw }) {
		let firstAttempt: string | undefined;
		msw.use(
			http.get(`${import.meta.env.VITE_API_URL}/projects/:projectId/files`, () =>
				HttpResponse.json([]),
			),
			http.post(
				`${import.meta.env.VITE_API_URL}/projects/:projectId/chats`,
				async ({ request }) => {
					const body = await request.text();
					const input = JSON.parse(body);
					if (
						input.message !== "Review this" ||
						input.attachments?.[0] !== "0199a3a0-0000-7000-8000-000000000001"
					)
						return new HttpResponse(null, { status: 400 });
					if (!firstAttempt) {
						firstAttempt = body;
						return new HttpResponse(null, { status: 503 });
					}
					if (body !== firstAttempt) return new HttpResponse(null, { status: 409 });
					const chat = storyChatFor(growthDesk);
					return HttpResponse.json(
						{
							chat,
							message: storyMessage({
								id: "c1",
								chatId: chat.id,
								by: "you",
								text: "Review this",
								at: chat.createdAt,
							}),
						},
						{ status: 201 },
					);
				},
			),
		);
	},
	play: async ({ mount, userEvent }) => {
		const first = await mount(<StoryApp path={newBotChatPath} key="first" />);
		const draft = await first.findByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(draft);
		await userEvent.paste("Review this");
		const drop = new DataTransfer();
		drop.items.add(new File(["sales,42"], "totals.csv", { type: "text/csv" }));
		draft.dispatchEvent(
			new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: drop }),
		);
		await first.findByRole("button", { name: "Remove totals.csv" });
		await waitFor(() => expect(first.getByRole("button", { name: "Start chat" })).toBeEnabled());
		await userEvent.click(first.getByRole("button", { name: "Start chat" }));
		await first.findByText(CHAT_NOT_STARTED);

		const restored = await mount(<StoryApp path={newBotChatPath} key="restored" />);
		await expect(
			await restored.findByRole("textbox", { name: "Message Growth Desk" }),
		).toHaveTextContent("Review this");
		await restored.findByRole("button", { name: "Remove totals.csv" });
		const send = restored.getByRole("button", { name: "Start chat" });
		await waitFor(() => expect(send).toBeEnabled());
		await userEvent.click(send);
		await restored.findByRole("log", { name: "Chat messages" });

		const next = await mount(<StoryApp path={newBotChatPath} key="next" />);
		await expect(
			await next.findByRole("textbox", { name: "Message Growth Desk" }),
		).toHaveTextContent(/^$/);
		await expect(next.queryByRole("button", { name: "Remove totals.csv" })).toBeNull();
	},
});

/** One long name wraps. Several share a summary while the full list remains accessible. */
export const LongReplyHintOnPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(...appHandlers({ bots: longNamedBots }));
	},
	render: () => <StoryApp path={`/${storyWorkspace.slug}/projects/${revenue.slug}/new`} />,
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Revenue" });
		await userEvent.click(draft);
		const height = 260;
		document.documentElement.style.setProperty("--visible-height", `${height}px`);
		const hint = await canvas.findByRole("status");
		for (const [index, bot] of longNamedBots.entries()) {
			await userEvent.paste(`@${bot.handle} `);
			const send = canvas.getByRole("button", { name: "Start chat" });
			await waitFor(() => {
				expect(hint).toHaveTextContent(bot.name);
				if (index > 0) expect(hint).toHaveTextContent(`and ${index} more will reply.`);
				expect(draft.scrollWidth).toBeLessThanOrEqual(draft.clientWidth);
				expect(hint.scrollWidth).toBeLessThanOrEqual(hint.clientWidth);
				expect(hint.getBoundingClientRect().right).toBeLessThanOrEqual(window.innerWidth);
				expect(hint.getBoundingClientRect().bottom).toBeLessThanOrEqual(height);
				expect(send.getBoundingClientRect().bottom).toBeLessThan(height);
			});
		}
	},
});

/** The keyboard can pan the page and shrink it while a long draft has focus. */
export const AboveTheKeyboard = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		const tabs = canvas.getByRole("navigation", { name: "Tabs" });
		await expect(draft.closest("form")?.getBoundingClientRect().bottom).toBeLessThan(
			tabs.getBoundingClientRect().top,
		);

		await userEvent.click(draft);
		await userEvent.paste(longDraft);
		const top = 48;
		const height = 340;
		document.documentElement.style.setProperty("--visible-top", `${top}px`);
		document.documentElement.style.setProperty("--visible-height", `${height}px`);
		await waitFor(() => {
			expect(draft.scrollHeight).toBeGreaterThan(draft.clientHeight);
			expect(draft.scrollTop + draft.clientHeight).toBeGreaterThanOrEqual(draft.scrollHeight - 1);
		});

		const back = canvas.getByRole("link", { name: "Back to Growth Desk" });
		const send = canvas.getByRole("button", { name: "Start chat" });
		await expect(back.getBoundingClientRect().top).toBeGreaterThanOrEqual(top);
		await expect(send.getBoundingClientRect().bottom).toBeLessThan(top + height - 12);
	},
});

/** The tabs can return before the keyboard closes, with a failed start under the draft. */
export const FailedStartOnPhone = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	beforeEach({ msw }) {
		msw.use(
			http.post(
				`${import.meta.env.VITE_API_URL}/projects/:projectId/chats`,
				() => new HttpResponse(null, { status: 503 }),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		const draft = await canvas.findByRole("textbox", { name: "Message Growth Desk" });
		await userEvent.click(draft);
		await userEvent.paste(longDraft);
		document.documentElement.style.setProperty("--visible-height", "260px");
		await userEvent.click(canvas.getByRole("button", { name: "Start chat" }));
		const error = await canvas.findByText(CHAT_NOT_STARTED);
		await expect(draft).toHaveFocus();
		await userEvent.click(error);
		const tabs = await canvas.findByRole("navigation", { name: "Tabs" });
		await expect(error.getBoundingClientRect().bottom).toBeLessThan(
			tabs.getBoundingClientRect().top,
		);

		// A clipped top border can leave the text and buttons visible.
		const form = draft.closest("form");
		if (!form) throw new Error("Missing chat form");
		const { left, width, top } = form.getBoundingClientRect();
		await expect(document.elementFromPoint(left + width / 2, top + 0.5)?.closest("form")).toBe(
			form,
		);
	},
});
