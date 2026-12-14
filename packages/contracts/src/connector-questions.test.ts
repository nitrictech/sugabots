import { describe, expect, it } from "vitest";
import { answerMismatch, filledIn, type QuestionForm } from "./connector-questions.ts";

const form = (field: QuestionForm["fields"][number]["field"], required = false): QuestionForm => ({
	fields: [{ name: "field", required, field }],
});

describe("whether an answer fills in its form", () => {
	it("takes a form filled in as asked, and one leaving optional fields out", () => {
		expect(answerMismatch(form({ kind: "text", label: "Name" }, true), { field: "Sam" })).toBe(
			undefined,
		);
		expect(answerMismatch(form({ kind: "text", label: "Name" }), {})).toBe(undefined);
	});

	it("asks for a required field left out or empty", () => {
		const name = form({ kind: "text", label: "Name" }, true);
		expect(answerMismatch(name, {})).toBe("Fill in Name.");
		expect(answerMismatch(name, { field: "" })).toBe("Fill in Name.");
	});

	it("reads a blank or empty choice as not filled in, whatever the field", () => {
		const email = form({ kind: "text", label: "Email", format: "email" });
		expect(answerMismatch(email, { field: "" })).toBe(undefined);
		const tags = form(
			{ kind: "choices", label: "Tags", options: [{ value: "a", label: "A" }] },
			true,
		);
		expect(answerMismatch(tags, { field: [] })).toBe("Fill in Tags.");
		expect(filledIn({ note: "", tags: [], ok: false })).toEqual({ ok: false });
	});

	it("reads only the answer's own fields, whatever the form calls them", () => {
		const named = (name: string): QuestionForm => ({
			fields: [{ name, required: false, field: { kind: "text", label: "Note" } }],
		});
		expect(answerMismatch(named("constructor"), {})).toBe(undefined);
		expect(answerMismatch(named("toString"), {})).toBe(undefined);
	});

	it("refuses a field the form doesn't have", () => {
		expect(answerMismatch(form({ kind: "boolean", label: "Ok" }), { other: true })).toBe(
			"The answer has a field the form doesn't ask for. Reload the question and answer it again.",
		);
	});

	it("checks each kind against its limits", () => {
		expect(
			answerMismatch(form({ kind: "number", label: "Size", integer: true, maximum: 3 }), {
				field: 2.5,
			}),
		).toBe("Size: enter a whole number.");
		expect(
			answerMismatch(
				form({ kind: "choices", label: "Tags", options: [{ value: "a", label: "A" }] }),
				{ field: ["a", "a"] },
			),
		).toBe("Tags: choose each option once.");
	});

	it("takes only real dates and RFC 3339 instants", () => {
		const day = form({ kind: "text", label: "Due", format: "date" });
		expect(answerMismatch(day, { field: "2024-02-29" })).toBe(undefined);
		expect(answerMismatch(day, { field: "2024-02-30" })).toBe("Due: enter a date.");
		expect(answerMismatch(day, { field: "2024-13-01" })).toBe("Due: enter a date.");
		const at = form({ kind: "text", label: "At", format: "date-time" });
		expect(answerMismatch(at, { field: "2026-12-11T09:30:00.000Z" })).toBe(undefined);
		expect(answerMismatch(at, { field: "2026-12-11t09:30:00z" })).toBe(undefined);
		expect(answerMismatch(at, { field: "2026-12-11T09:30Z" })).toBe("At: enter a date and time.");
		expect(answerMismatch(at, { field: "2024-02-30T10:00:00Z" })).toBe(
			"At: enter a date and time.",
		);
		expect(answerMismatch(at, { field: "2024-01-01T24:00:00Z" })).toBe(
			"At: enter a date and time.",
		);
	});
});
