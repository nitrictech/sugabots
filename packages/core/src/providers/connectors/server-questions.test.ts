import { describe, expect, it } from "vitest";
import { readServerQuestion } from "./server-questions.ts";

/** A form question asking for the one property `property`, named `field`. */
const asking = (property: Record<string, unknown>, required: string[] = []) => ({
	message: "Which?",
	requestedSchema: { type: "object", properties: { field: property }, required },
});

/** The field a form question with `property` reads into, or undefined when it is turned down. */
const fieldOf = (property: Record<string, unknown>, required?: string[]) => {
	const read = readServerQuestion(asking(property, required));
	return read?.request.mode === "form" ? read.request.form.fields[0] : undefined;
};

describe("reading a server's question", () => {
	it("reads each kind of form property MCP allows", () => {
		expect(fieldOf({ type: "string", title: "Name", minLength: 2 }, ["field"])).toEqual({
			name: "field",
			required: true,
			field: { kind: "text", label: "Name", minLength: 2 },
		});
		expect(fieldOf({ type: "string", format: "date" })?.field).toEqual({
			kind: "text",
			label: "field",
			format: "date",
		});
		expect(fieldOf({ type: "integer", minimum: 1 })?.field).toEqual({
			kind: "number",
			label: "field",
			integer: true,
			minimum: 1,
		});
		expect(fieldOf({ type: "boolean", default: true })?.field).toEqual({
			kind: "boolean",
			label: "field",
			default: true,
		});
	});

	it("labels single and multiple choices however the server names them", () => {
		expect(fieldOf({ type: "string", enum: ["a", "b"], enumNames: ["A", "B"] })?.field).toEqual({
			kind: "choice",
			label: "field",
			options: [
				{ value: "a", label: "A" },
				{ value: "b", label: "B" },
			],
		});
		expect(fieldOf({ type: "string", oneOf: [{ const: "a", title: "A" }] })?.field).toMatchObject({
			kind: "choice",
			options: [{ value: "a", label: "A" }],
		});
		expect(
			fieldOf({ type: "array", items: { anyOf: [{ const: "a", title: "A" }] }, maxItems: 1 })
				?.field,
		).toMatchObject({ kind: "choices", options: [{ value: "a", label: "A" }], maxItems: 1 });
		expect(fieldOf({ type: "array", items: { enum: ["a"] } })?.field).toMatchObject({
			kind: "choices",
			options: [{ value: "a", label: "a" }],
		});
	});

	it("keeps a default only when the field could be sent with it", () => {
		expect(fieldOf({ type: "string", enum: ["a"], default: "a" })?.field).toMatchObject({
			default: "a",
		});
		expect(fieldOf({ type: "string", enum: ["a"], default: "nope" })?.field).not.toHaveProperty(
			"default",
		);
		expect(fieldOf({ type: "string", maxLength: 2, default: "long" })?.field).not.toHaveProperty(
			"default",
		);
		expect(fieldOf({ type: "number", maximum: 3, default: 9 })?.field).not.toHaveProperty(
			"default",
		);
	});

	it("turns down a form it can't show or that oversteps its limits", () => {
		expect(fieldOf({ type: "object" })).toBeUndefined();
		expect(fieldOf({ type: "array", items: {} })).toBeUndefined();
		expect(fieldOf({ type: "string", minLength: -3 })).toBeUndefined();
		expect(fieldOf({ type: "string", minLength: 5, maxLength: 2 })).toBeUndefined();
		expect(fieldOf({ type: "number", minimum: 3, maximum: 1 })).toBeUndefined();
		expect(fieldOf({ type: "string", enum: ["x", "x"] })).toBeUndefined();
		expect(fieldOf({ type: "array", items: { enum: ["a"] }, minItems: 2 })).toBeUndefined();
		expect(
			readServerQuestion({
				message: "?",
				requestedSchema: { type: "object", properties: { "": { type: "string" } } },
			}),
		).toBeUndefined();
		expect(
			fieldOf({ type: "string", enum: Array.from({ length: 51 }, (_, index) => `${index}`) }),
		).toBeUndefined();
		const fields = Object.fromEntries(
			Array.from({ length: 31 }, (_, index) => [`f${index}`, { type: "string" }]),
		);
		expect(
			readServerQuestion({ message: "?", requestedSchema: { type: "object", properties: fields } }),
		).toBeUndefined();
		expect(
			readServerQuestion({ ...asking({ type: "string" }), message: "x".repeat(2_001) }),
		).toBeUndefined();
	});

	it("opens only a safe page, as the address the browser will open", () => {
		const page = (url: string) => readServerQuestion({ mode: "url", message: "Sign in", url });

		expect(page("https://wiki.example.com/connect?x=1")).toEqual({
			message: "Sign in",
			request: { mode: "url", url: "https://wiki.example.com/connect?x=1" },
		});
		expect(page("http://localhost:3000/connect")?.request).toEqual({
			mode: "url",
			url: "http://localhost:3000/connect",
		});
		expect(page("http://wiki.example.com/connect")).toBeUndefined();
		expect(page("https://accounts.google.com@evil.example/x")).toBeUndefined();
		expect(page("javascript:alert(1)")).toBeUndefined();
		expect(page("not a url")).toBeUndefined();
	});
});
