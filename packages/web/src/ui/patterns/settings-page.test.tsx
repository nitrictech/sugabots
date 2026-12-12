import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsNameRow } from "@/ui/patterns/settings-page.tsx";

afterEach(cleanup);

describe("SettingsNameRow", () => {
	function edit(onCommit: (name: string) => unknown, typed: string) {
		render(<SettingsNameRow name="Lisbon trip" onCommit={onCommit} />);
		const field = screen.getByRole("textbox", { name: "Name" }) as HTMLInputElement;
		fireEvent.change(field, { target: { value: typed } });
		return field;
	}

	it("saves the name trimmed when the field is left", () => {
		const onCommit = vi.fn();
		const field = edit(onCommit, "  Porto trip  ");

		fireEvent.blur(field);

		expect(onCommit).toHaveBeenCalledWith("Porto trip");
		expect(field.value).toBe("Porto trip");
	});

	it("puts the saved name back on Escape, without saving", () => {
		const onCommit = vi.fn();
		const field = edit(onCommit, "Porto trip");

		fireEvent.keyDown(field, { key: "Escape" });
		fireEvent.blur(field);

		expect(field.value).toBe("Lisbon trip");
		expect(onCommit).not.toHaveBeenCalled();
	});

	it("puts the saved name back when saving fails", async () => {
		const field = edit(() => Promise.reject(new Error("Offline")), "Porto trip");

		fireEvent.blur(field);

		await waitFor(() => expect(field.value).toBe("Lisbon trip"));
	});
});
