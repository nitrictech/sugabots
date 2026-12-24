import type { ToolCallPart } from "@sugabots/contracts";
import { describe, expect, it } from "vitest";
import type { MarkedConnector } from "@/lib/connectors.ts";
import {
	describeCompactStep,
	describeNote,
	describeStep,
	describeToolSource,
	toolLineText,
} from "./tool-steps.ts";

let nextId = 0;

function call(tool: string, over: Partial<ToolCallPart> = {}): ToolCallPart {
	nextId += 1;
	return {
		type: "tool_call",
		id: `0199a3a0-0000-7000-8000-${String(nextId).padStart(12, "0")}`,
		tool,
		input: {},
		output: { ok: true },
		status: "completed",
		error: null,
		approval: null,
		atOffset: 0,
		startedAt: "2026-09-14T00:00:00.000Z",
		finishedAt: "2026-09-14T00:00:02.000Z",
		...over,
	};
}

const markedConnectors = new Map<string, MarkedConnector>([
	["sentry", { name: "Sentry" }],
	["linear", { name: "Linear" }],
	["hubspot", { name: "HubSpot" }],
]);

const waiting = {
	status: "awaiting_approval" as const,
	finishedAt: null,
	approval: {
		id: "approval-1",
		status: "pending" as const,
		approvers: "chat" as const,
		decidedByName: null,
		decidedAt: null,
	},
};

it.each(["pending", "denied"] as const)(
	"identifies a %s Sugabots-supplied connector tool by its connector",
	(status) => {
		const upload = call("file_service__upload_file", {
			...waiting,
			input: { file: "file-1" },
			approval: { ...waiting.approval, status },
		});
		const connector = { name: "Acme Documents" };
		expect(describeToolSource(upload, connector)).toBe("Acme Documents");
		expect(describeStep(upload, new Map([["file-1", "Report.pdf"]]), connector)).toMatchObject({
			action: "Upload file in Acme Documents",
			subject: { text: "Report.pdf" },
		});
	},
);

describe("a reply's tool line", () => {
	it("names each tool source once, and how long they took together", () => {
		expect(
			toolLineText(
				[call("hubspot__search"), call("hubspot__get_deal"), call("sentry__search")],
				markedConnectors,
			),
		).toBe("Used HubSpot and Sentry for 6s");
	});

	it("gives a sub-second total in milliseconds, and a longer one in whole seconds", () => {
		expect(
			toolLineText(
				[call("sentry__search", { finishedAt: "2026-09-14T00:00:00.473Z" })],
				markedConnectors,
			),
		).toBe("Used Sentry for 473ms");
		expect(
			toolLineText(
				[call("sentry__search", { finishedAt: "2026-09-14T00:00:31.960Z" })],
				markedConnectors,
			),
		).toBe("Used Sentry for 32s");
	});

	it("says what the reply is waiting to have approved", () => {
		expect(
			toolLineText(
				[call("sentry__search"), call("linear__create_issue", waiting)],
				markedConnectors,
			),
		).toBe("Used Sentry, waiting on Linear approval");
		expect(toolLineText([call("linear__create_issue", waiting)], markedConnectors)).toBe(
			"Waiting on Linear approval",
		);
	});

	it("says which tool source was refused", () => {
		const denied = {
			approval: {
				id: "approval-1",
				status: "denied" as const,
				approvers: "chat" as const,
				decidedByName: "Rowan",
				decidedAt: null,
			},
		};
		expect(
			toolLineText(
				[call("sentry__search"), call("linear__create_issue", denied)],
				markedConnectors,
			),
		).toBe("Used Sentry, Linear denied");
	});

	it("names a connector call blocked by Deny without claiming it ran", () => {
		const denied = call("wiki__wipe", {
			status: "failed",
			output: { _tag: "ApprovalRefused", isRetryable: false },
			error: "This wasn't allowed, so it didn't run",
		});
		const connector = { name: "Acme Wiki" };
		expect(describeStep(denied, new Map(), connector)).toEqual({
			action: "Wipe in Acme Wiki",
			subject: undefined,
		});
		expect(describeNote(denied)).toEqual({ text: denied.error, failed: true });
		expect(toolLineText([denied], new Map([["wiki", connector]]))).toBe("Acme Wiki denied");
	});

	it.each([
		["ApprovalRefused", "This wasn't allowed, so it didn't run"],
		[
			"ApprovalRefused",
			"The tool wasn't run because the connector is off or its tool is set to Deny.",
		],
		["ApprovalRefused", "The tool wasn't run: its approval no longer applies."],
		["ActionForbidden", "You aren't allowed to do that here."],
		["ResourceHidden", "There's no such connector, or you can't see it"],
		["BotCannotReach", "This bot can't reach that connector, though you can."],
	])("shows a later %s refusal without attributing it to the member (%s)", (_tag, error) => {
		const refused = call("wiki__wipe", {
			status: "failed",
			error,
			output: { _tag, userMessage: error, isRetryable: false },
			approval: { ...waiting.approval, status: "allowed", decidedByName: "Sam" },
		});
		expect(describeNote(refused)).toEqual({ text: error, failed: true });
		expect(toolLineText([refused], new Map([["wiki", { name: "Acme Wiki" }]]))).toBe(
			"Acme Wiki denied",
		);
		expect(describeStep(refused, new Map(), { name: "Acme Wiki" }).action).toBe(
			"Wipe in Acme Wiki",
		);
	});

	it("names a member only for their denied decision", () => {
		expect(
			describeNote(
				call("wiki__wipe", {
					approval: { ...waiting.approval, status: "denied", decidedByName: "Sam" },
				}),
			),
		).toEqual({ text: "Denied by Sam", failed: true });
	});

	it("keeps an uncertain write distinct from a refusal before dispatch", () => {
		const error = "Check the service before trying again.";
		const uncertain = call("wiki__wipe", {
			status: "failed",
			error,
			output: { _tag: "ExternalChangeUncertain", userMessage: error, isRetryable: false },
			approval: { ...waiting.approval, status: "allowed", decidedByName: "Sam" },
		});
		expect(describeNote(uncertain)).toEqual({ text: error, failed: true });
		expect(toolLineText([uncertain], new Map([["wiki", { name: "Acme Wiki" }]]))).toBe(
			"Used Acme Wiki for 2s",
		);
	});

	it("says what is still running", () => {
		expect(
			toolLineText(
				[call("sentry__search", { status: "running", finishedAt: null })],
				markedConnectors,
			),
		).toBe("Using Sentry");
	});

	it("names a built-in tool by itself, and a connector it no longer knows by its handle", () => {
		expect(toolLineText([call("web_search"), call("acme_crm__list")], markedConnectors)).toBe(
			"Used Web search and Acme crm for 4s",
		);
	});

	it("names the file tools together, as one tool source", () => {
		expect(
			toolLineText([call("file_edit"), call("file_read"), call("file_write")], markedConnectors),
		).toBe("Used Files for 6s");
	});
});

describe("a call that changes a file, as its step says it", () => {
	const fileId = "0199a3a0-0000-7000-8000-0000000000f1";
	const written = { status: "written", fileId, kind: "markdown", title: "Launch plan", version: 4 };
	const said = (tool: string, input: Record<string, unknown>, output: Record<string, unknown>) => {
		const { action, subject } = describeStep(call(tool, { input, output }), new Map());
		return subject ? `${action} ${subject.text}` : action;
	};

	it("names the file it wrote a version of", () => {
		expect(said("file_edit", { fileId }, written)).toBe("Edited Launch plan");
		expect(said("file_write", { fileId, title: "Launch plan" }, written)).toBe(
			"Rewrote Launch plan",
		);
		expect(said("file_write", { title: "Launch plan" }, written)).toBe("Created Launch plan");
	});

	it("says a change left waiting as a suggestion was suggested, not made", () => {
		const suggested = { status: "suggested", note: "It waits for a member to accept it." };

		expect(said("file_edit", { fileId }, suggested)).toBe("Suggested a change to a file");
		expect(said("file_write", { fileId, title: "Launch plan" }, suggested)).toBe(
			"Suggested a change to Launch plan",
		);
	});

	it("says a change that left the file as it was changed nothing", () => {
		const unchanged = { status: "unchanged", note: "The file already reads that way." };

		expect(said("file_edit", { fileId }, unchanged)).toBe("Found nothing to change in a file");
		expect(said("file_write", { fileId, title: "Launch plan" }, unchanged)).toBe(
			"Found nothing to change in Launch plan",
		);
	});
});

describe("a call to save the bot's instructions, as its step says it", () => {
	const decided = { ...waiting.approval, decidedByName: "Anita" };

	it("says they were saved once an allowed call saved them", () => {
		const saved = call("save_instructions", {
			output: { saved: true, settingsUrl: "https://sugabots.test/acme/bots/trip-planner/settings" },
			approval: { ...decided, status: "allowed" },
		});
		expect(describeStep(saved, new Map())).toEqual({ action: "Saved its instructions" });
	});

	it.each<[string, Partial<ToolCallPart>]>([
		[
			"a member denied",
			{
				output: { status: "denied", reason: "A member denied this action" },
				approval: { ...decided, status: "denied" },
			},
		],
		["still waiting for approval", { ...waiting, output: null }],
		[
			"allowed but refused when it ran",
			{
				status: "failed",
				output: { _tag: "ActionForbidden", isRetryable: false },
				error: "You aren't allowed to do that here.",
				approval: { ...decided, status: "allowed" },
			},
		],
	])("says a call %s only asked to change them", (_state, over) => {
		expect(describeStep(call("save_instructions", over), new Map())).toEqual({
			action: "Asked to change its instructions",
		});
	});

	it.each<[string, Partial<ToolCallPart>]>([
		["Waiting", { ...waiting, output: null }],
		["Denied", { output: { status: "denied" }, approval: { ...decided, status: "denied" } }],
		// Allowed and saving, but not saved yet.
		["Allowed", { status: "running", output: null, approval: { ...decided, status: "allowed" } }],
		["Saved", { output: { saved: true }, approval: { ...decided, status: "allowed" } }],
	])("says %s beside the change on a narrow row", (outcome, over) => {
		expect(describeCompactStep(call("save_instructions", over))).toEqual({
			action: "Instruction change",
			outcome,
		});
	});
});
