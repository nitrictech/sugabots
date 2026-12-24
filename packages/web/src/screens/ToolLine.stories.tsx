import type { Message, ToolCallPart } from "@sugabots/contracts";
import { expect, within } from "storybook/test";
import preview from "#storybook/preview";
import { WorkedFor } from "./ToolLine.tsx";

const message: Message = {
	id: "0199a3a0-0000-7000-8000-000000000610",
	chatId: "0199a3a0-0000-7000-8000-000000000611",
	author: {
		kind: "bot",
		id: "0199a3a0-0000-7000-8000-000000000612",
		name: "Issue Triager",
		handle: "issue-triager",
		color: "green",
		eyes: "arc",
		shape: "circle",
	},
	status: "complete",
	createdAt: "2026-09-22T04:30:00.000Z",
	finishedAt: "2026-09-22T04:30:03.000Z",
	content: "The changelog is temporarily unavailable.",
	parts: [
		{
			type: "tool_call",
			id: "0199a3a0-0000-7000-8000-000000000613",
			tool: "web_fetch",
			input: { url: "https://linear.app/changelog" },
			output: null,
			status: "failed",
			error: "The page returned an HTTP 503.",
			approval: null,
			atOffset: 0,
			startedAt: "2026-09-22T04:30:01.000Z",
			finishedAt: "2026-09-22T04:30:02.000Z",
		},
	],
};

const meta = preview.meta({
	title: "Product/ToolLine",
	component: WorkedFor,
	args: { message, markedConnectors: new Map(), fileNames: new Map(), className: "max-w-96" },
});

/** FailedCall shows the error a botâ€™s tool returned and lets a member inspect the input. */
export const FailedCall = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		await userEvent.click(await canvas.findByRole("button", { name: /linear\.app/ }));
		const error = await canvas.findByRole("figure", { name: "Error" });
		await expect(error).toHaveTextContent("The page returned an HTTP 503.");
		await userEvent.click(canvas.getByRole("button", { name: "Show input" }));
		await expect(canvas.getByRole("figure", { name: "Input" })).toHaveTextContent(
			"https://linear.app/changelog",
		);
	},
});

/** A tool set to Deny has no approval decision and never ran. */
export const DeniedByAccess = meta.story({
	args: {
		markedConnectors: new Map([["wiki", { name: "Acme Wiki" }]]),
		message: {
			...message,
			content: "The connector tool is set to Deny.",
			parts: [
				{
					type: "tool_call",
					id: "0199a3a0-0000-7000-8000-000000000614",
					tool: "wiki__wipe",
					input: {},
					output: { _tag: "ApprovalRefused", isRetryable: false },
					status: "failed",
					error: "This wasn't allowed, so it didn't run",
					approval: null,
					atOffset: 0,
					startedAt: "2026-09-22T04:30:01.000Z",
					finishedAt: "2026-09-22T04:30:01.025Z",
				},
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		await expect(
			canvas.getByRole("button", {
				name: "Wipe in Acme Wiki This wasn't allowed, so it didn't run",
			}),
		).toBeVisible();
	},
});

const call = (
	suffix: string,
	tool: string,
	input: Record<string, unknown>,
	output: Record<string, unknown> = {},
) => ({
	type: "tool_call" as const,
	id: `0199a3a0-0000-7000-8000-0000000006${suffix}`,
	tool,
	input,
	output,
	status: "completed" as const,
	error: null,
	approval: null,
	atOffset: 0,
	startedAt: "2026-09-22T04:30:01.000Z",
	finishedAt: "2026-09-22T04:30:02.000Z",
});

/**
 * BuiltInTools: each of the product's own tools by its family's icon, a file
 * for the file tools, the computer for copying to it and a terminal for a
 * command, the Sugabots mark for the workspace's own, and the wrench only for
 * one in no family.
 */
export const BuiltInTools = meta.story({
	args: {
		message: {
			...message,
			content: "",
			parts: [
				call("20", "run_command", { command: "npm test -- billing" }, { exitCode: 0 }),
				call("21", "web_search", { query: "pg-boss vs graphile worker" }),
				call(
					"22",
					"web_fetch",
					{ url: "https://worker.graphile.org" },
					{ title: "Graphile Worker" },
				),
				call(
					"23",
					"file_write",
					{ title: "Postgres job queues" },
					{ title: "Postgres job queues" },
				),
				call("24", "file_edit", { fileId: "f" }, { title: "Postgres job queues" }),
				call("25", "read_docs", { page: "automations" }),
				call("27", "copy_file_to_computer", {}),
				call("28", "create_project", { name: "Exports" }),
				call("26", "a_tool_with_no_icon", {}),
			],
		},
	},
	play: async ({ canvas, canvasElement, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		const lineOf = async (text: RegExp) =>
			(await canvas.findByRole("button", { name: text })).closest("[data-slot]") ?? canvasElement;
		await expect(
			(await lineOf(/^Ran/)).querySelector('[data-icon-name="SquareTerminal"]'),
		).not.toBeNull();
		await expect(
			(await lineOf(/^Created/)).querySelector('[data-icon-name="FileText"]'),
		).not.toBeNull();
		await expect(
			(await lineOf(/^Edited/)).querySelector('[data-icon-name="FileText"]'),
		).not.toBeNull();
		await expect(
			(await lineOf(/^Copied/)).querySelector('[data-icon-name="Monitor"]'),
		).not.toBeNull();
		await expect(
			(await lineOf(/^A tool with no icon/)).querySelector('[data-icon-name="Wrench"]'),
		).not.toBeNull();
	},
});

/** The group gives a failure count before the member opens the individual steps. */
export const FailedAmongSeveral = meta.story({
	args: {
		message: {
			...message,
			content: "",
			parts: [
				call("30", "read_file", { path: "logo_inline.txt" }),
				call("31", "file_read", {}, { title: "Brand guide" }),
				call("32", "file_read", {}, { title: "Logo notes" }),
				{
					...call("33", "file_read", {}),
					status: "failed",
					output: null,
					error: "No file with that id in this project.",
				},
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		const group = await canvas.findByRole("button", { name: /3 steps, 1 failed/ });
		group.focus();
		await userEvent.keyboard("{Enter}");
		await expect(await canvas.findByRole("button", { name: /Read a file Failed/ })).toBeVisible();
		await userEvent.keyboard(" ");
		await expect(group).toHaveAttribute("aria-expanded", "false");
	},
});

/** A refused call never ran, so only the other call counts as a failure. */
export const RefusedAndFailed = meta.story({
	args: {
		markedConnectors: new Map([["wiki", { name: "Acme Wiki" }]]),
		message: {
			...message,
			content: "",
			parts: [
				{
					...call("35", "wiki__search", { query: "Changelog" }),
					status: "failed",
					output: null,
					error: "The search timed out.",
				},
				{
					...call("36", "wiki__publish", {}, { _tag: "ApprovalRefused", isRetryable: false }),
					status: "failed",
					error: "The tool wasn't run because the connector is off or its tool is set to Deny.",
				},
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		await userEvent.click(
			await canvas.findByRole("button", { name: "Acme Wiki 2 steps, 1 denied, 1 failed" }),
		);
		await expect(canvas.getByRole("button", { name: /Search\s*Changelog Failed/ })).toBeVisible();
		const refused = canvas.getByRole("button", { name: /Publish .*The tool wasn't run/ });
		refused.focus();
		await userEvent.keyboard("{Enter}");
		await expect(await canvas.findByRole("figure", { name: "Error" })).toHaveTextContent(
			"The tool wasn't run because the connector is off or its tool is set to Deny.",
		);
		await userEvent.keyboard(" ");
		await expect(refused).toHaveAttribute("aria-expanded", "false");
	},
});

/** A long result stays scrollable and its links stay usable at phone width. */
export const LongResults = meta.story({
	globals: { viewport: { value: "iphone12", isRotated: false } },
	args: {
		message: {
			...message,
			content: "",
			parts: [
				call(
					"34",
					"web_search",
					{ query: "Postgres releases" },
					{
						results: Array.from({ length: 6 }, (_, index) => ({
							title: `PostgreSQL ${18 - index} release notes`,
							url: `https://www.postgresql.org/docs/release/${18 - index}.0/`,
						})),
					},
				),
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		await userEvent.click(await canvas.findByRole("button", { name: /Searched the web/ }));
		const preview = await canvas.findByRole("region", { name: "Tool value" });
		preview.focus();
		await userEvent.tab();
		await expect(canvas.getByRole("link", { name: /release\/18\.0/ })).toHaveFocus();
		const more = canvas.getByRole("button", { name: "Show more" });
		await userEvent.click(more);
		await expect(more).toHaveAttribute("aria-expanded", "true");
		await expect(canvas.queryByRole("region", { name: "Tool value" })).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: "Show less" }));
		await expect(more).toHaveAttribute("aria-expanded", "false");
	},
});

/** A completed call to one of the file tools, with what it returned. */
function fileCall(
	id: string,
	tool: string,
	input: Record<string, unknown>,
	output: Record<string, unknown>,
): ToolCallPart {
	return {
		type: "tool_call",
		id: `0199a3a0-0000-7000-8000-000000000${id}`,
		tool,
		input,
		output,
		status: "completed",
		error: null,
		approval: null,
		atOffset: 0,
		startedAt: "2026-09-22T04:30:01.000Z",
		finishedAt: "2026-09-22T04:30:02.000Z",
	};
}

const PLAN_ID = "0199a3a0-0000-7000-8000-0000000000f1";
const answered = "I suggested the new target in the plan. The title already read that way.";

/**
 * Changes to a live document that wrote no version: one left waiting as a
 * suggestion, answering an edit request, and one that changed nothing. Each
 * says so, rather than that the file was edited or rewritten.
 */
export const FileChangesNotWritten = meta.story({
	args: {
		message: {
			...message,
			id: "0199a3a0-0000-7000-8000-000000000620",
			content: answered,
			parts: [
				fileCall(
					"621",
					"file_edit",
					{ fileId: PLAN_ID, baseVersion: 3, oldText: "40", newText: "60" },
					{ status: "suggested", note: "The change waits in the file as a suggestion." },
				),
				fileCall(
					"622",
					"file_write",
					{
						fileId: PLAN_ID,
						baseVersion: 3,
						title: "Q4 outreach plan",
						content: "# Q4 outreach plan",
					},
					{ status: "unchanged", note: "The file already reads that way." },
				),
				{ type: "text", text: answered },
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: /^Worked for/ }));
		await expect(
			await canvas.findByRole("button", { name: /^Suggested a change to a file/ }),
		).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: /^Found nothing to change in\s*Q4 outreach plan/ }),
		).toBeVisible();
	},
});

/** The member allowed the call, but a later execution check refused it. */
export const AllowedThenRefused = meta.story({
	args: {
		markedConnectors: new Map([["wiki", { name: "Acme Wiki" }]]),
		message: {
			...message,
			parts: [
				{
					...call("40", "wiki__wipe", {}),
					status: "failed",
					output: {
						_tag: "ApprovalRefused",
						isRetryable: false,
						userMessage: "This wasn't allowed, so it didn't run",
					},
					error: "This wasn't allowed, so it didn't run",
					approval: {
						id: "approval-40",
						status: "allowed",
						approvers: "chat",
						decidedByName: "Sam",
						decidedAt: "2026-09-22T04:30:01.000Z",
					},
				},
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		await expect(
			canvas.getByRole("button", { name: /Wipe in Acme Wiki This wasn't allowed/ }),
		).toBeVisible();
		await expect(canvas.queryByText("Denied by Sam")).toBeNull();
		await userEvent.click(canvas.getByRole("button", { name: /Wipe in Acme Wiki/ }));
		await expect(canvas.getByRole("figure", { name: "Error" })).toHaveTextContent(
			"This wasn't allowed, so it didn't run",
		);
	},
});

/** Deny blocks dispatch after Allow; the safe reason remains visible on a phone. */
export const AllowedThenDeny = meta.story({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	args: {
		markedConnectors: new Map([["wiki", { name: "Acme Wiki" }]]),
		message: {
			...message,
			parts: [
				{
					...call("41", "wiki__wipe", {}),
					status: "failed",
					output: {
						_tag: "ApprovalRefused",
						isRetryable: false,
						userMessage:
							"The tool wasn't run because the connector is off or its tool is set to Deny.",
					},
					error: "The tool wasn't run because the connector is off or its tool is set to Deny.",
					approval: {
						id: "approval-41",
						status: "allowed",
						approvers: "chat",
						decidedByName: "Sam",
						decidedAt: "2026-09-22T04:30:01.000Z",
					},
				},
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		const refused = canvas.getByRole("button", { name: /Wipe in Acme Wiki The tool wasn't run/ });
		await expect(refused).toBeVisible();
		await expect(refused.scrollWidth).toBeLessThanOrEqual(refused.clientWidth);
		await expect(canvas.queryByText("Denied by Sam")).toBeNull();
		await userEvent.click(refused);
		await expect(canvas.getByRole("figure", { name: "Error" })).toHaveTextContent(
			"The tool wasn't run because the connector is off or its tool is set to Deny.",
		);
	},
});

const instructionsCall = (suffix: string, status: "allowed" | "denied"): ToolCallPart => ({
	...call(
		suffix,
		"save_instructions",
		{ instructions: "Name a release owner beside the verdict.", description: "Reviews releases." },
		status === "allowed"
			? { saved: true, settingsUrl: "https://sugabots.test/acme/bots/release-adviser/settings" }
			: { status: "denied", reason: "A member denied this action" },
	),
	approval: {
		id: `approval-${suffix}`,
		status,
		approvers: "chat",
		decidedByName: "Lorraine Delgado",
		decidedAt: "2026-09-22T04:30:01.000Z",
	},
});

/** With room, a change to the bot's instructions says in full what it did and who decided. */
export const InstructionChanges = meta.story({
	args: {
		className: "max-w-2xl",
		message: {
			...message,
			content: "",
			parts: [
				instructionsCall("50", "denied"),
				{ type: "text", text: "I'll save it without the new section:" },
				instructionsCall("51", "allowed"),
			],
		},
	},
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		await expect(
			await canvas.findByRole("button", {
				name: "Asked to change its instructions Denied by Lorraine Delgado",
			}),
		).toBeVisible();
		await expect(
			canvas.getByRole("button", { name: "Saved its instructions Allowed by Lorraine Delgado" }),
		).toBeVisible();
	},
});

/** On a phone the row keeps the change and its outcome, and opens to the rest. */
export const InstructionChangesOnAPhone = InstructionChanges.extend({
	globals: { viewport: { value: "iphone5", isRotated: false } },
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Worked for 3s" }));
		const saved = await canvas.findByRole("button", { name: "Instruction change Saved" });
		const denied = canvas.getByRole("button", { name: "Instruction change Denied" });
		for (const row of [saved, denied]) {
			await expect(within(row).getByText("Instruction change").getClientRects()).toHaveLength(1);
		}
		await userEvent.click(denied);
		await expect(denied).toHaveAccessibleName("Asked to change its instructions");
		await expect(canvas.getByText("Denied by Lorraine Delgado")).toBeVisible();
		await userEvent.click(saved);
		await expect(saved).toHaveAccessibleName("Saved its instructions");
		await expect(canvas.getByText("Allowed by Lorraine Delgado")).toBeVisible();
	},
});
