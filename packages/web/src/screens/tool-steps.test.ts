import type { ConnectorQuestion, ToolCallPart } from "@sugabots/contracts";
import { describe, expect, it } from "vitest";
import type { MarkedConnector } from "@/lib/connectors.ts";
import { describeNote, describeStep, toolLineText } from "./tool-steps.ts";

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

/** A call whose connector asked Rowan a question, standing as `status` says. */
function asking(status: ConnectorQuestion["status"]): Partial<ToolCallPart> {
	const pending = status === "pending";
	return {
		status: pending ? "running" : "completed",
		finishedAt: pending ? null : "2026-09-14T00:00:02.000Z",
		question: {
			id: "0199a3a0-0000-7000-8000-0000000000c1",
			askerId: "0199a3a0-0000-7000-8000-0000000000a1",
			askerName: "Rowan",
			status,
			...(status === "closed" && { closedBecause: "timedOut" as const }),
			askedAt: "2026-09-14T00:00:00.000Z",
			settledAt: pending ? null : "2026-09-14T00:00:01.000Z",
		},
	};
}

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

	it("says what the reply is waiting to have answered", () => {
		expect(
			toolLineText(
				[call("sentry__search"), call("linear__create_issue", asking("pending"))],
				markedConnectors,
			),
		).toBe("Used Sentry, waiting on an answer for Linear");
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

describe("what a call's line says of its connector's question", () => {
	it("says whom it waits for, then who answered or declined, or that nobody did", () => {
		const note = (status: ConnectorQuestion["status"]) =>
			describeNote(call("linear__create_issue", asking(status)))?.text;

		expect(note("pending")).toBe("Waiting for Rowan to answer");
		expect(note("answered")).toBe("Answered by Rowan");
		expect(note("declined")).toBe("Declined by Rowan");
		expect(note("closed")).toBe("Not answered within 10 minutes");
	});

	it("says what came of the question of a call that was allowed first", () => {
		const allowed = {
			id: "approval-1",
			status: "allowed" as const,
			approvers: "chat" as const,
			decidedByName: "Sam",
			decidedAt: null,
		};
		const note = (status: ConnectorQuestion["status"]) =>
			describeNote(call("linear__create_issue", { ...asking(status), approval: allowed }))?.text;

		expect(note("pending")).toBe("Waiting for Rowan to answer");
		expect(note("declined")).toBe("Declined by Rowan");
	});
});
