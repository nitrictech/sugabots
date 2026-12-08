import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconButton } from "@/ui/icon-button.tsx";
import { MemberAvatar } from "@/ui/member-avatar.tsx";
import { SearchField, useSearchFilter } from "@/ui/search-field.tsx";
import { SettingsNameRow } from "@/ui/settings-page.tsx";
import { ToastProvider, useToastActions } from "@/ui/toast.tsx";
import { TooltipProvider } from "@/ui/tooltip.tsx";

afterEach(cleanup);

it("shows a toast sent when its screen first opens", async () => {
	function Screen() {
		const { add } = useToastActions();
		useEffect(() => {
			add({ title: "Upload paused" });
		}, [add]);
		return null;
	}

	render(
		<ToastProvider>
			<Screen />
		</ToastProvider>,
	);
	expect(await screen.findByRole("dialog", { name: "Upload paused" })).toBeDefined();
});

describe("IconButton", () => {
	it("names itself for assistive technology from the label it requires", () => {
		render(
			<TooltipProvider>
				<IconButton label="New chat" onClick={vi.fn()}>
					<svg />
				</IconButton>
			</TooltipProvider>,
		);

		screen.getByRole("button", { name: "New chat" });
	});

	it("can be a link, for a control that navigates rather than acts", () => {
		render(
			<TooltipProvider>
				<IconButton label="Workspace settings" render={<a href="/setup" />}>
					<svg />
				</IconButton>
			</TooltipProvider>,
		);

		const link = screen.getByRole("link", { name: "Workspace settings" });

		expect(link.getAttribute("href")).toBe("/setup");
	});
});

describe("MemberAvatar", () => {
	it("falls back to initials until there is a photo", () => {
		render(<MemberAvatar member={{ name: "Rowan Ellis", email: "rowan@example.com" }} />);

		expect(screen.getByTitle("Rowan Ellis").textContent).toBe("RE");
	});

	it("gives two letters for a single name, so a stack stays even", () => {
		render(<MemberAvatar member={{ name: "Juno", email: "juno@example.com" }} />);

		expect(screen.getByTitle("Juno").textContent).toBe("JU");
	});
});

describe("SearchField", () => {
	function Search() {
		const [query, setQuery] = useState("");
		return <SearchField label="Search bots" value={query} onChange={setQuery} />;
	}

	it("clears what was typed on Escape", () => {
		render(<Search />);
		const field = screen.getByRole("searchbox", { name: "Search bots" });

		fireEvent.change(field, { target: { value: "trip" } });
		fireEvent.keyDown(field, { key: "Escape" });

		expect((field as HTMLInputElement).value).toBe("");
	});
});

describe("useSearchFilter", () => {
	const bots = [
		{ name: "Trip Planner", handle: "trips" },
		{ name: "Inbox Sorter", handle: "rowan-mail" },
	];

	function FilteredBots() {
		const { query, setQuery, matches } = useSearchFilter(bots, (bot) => [bot.name, bot.handle]);
		return (
			<>
				<SearchField label="Search bots" value={query} onChange={setQuery} />
				<ul>
					{matches.map((bot) => (
						<li key={bot.name}>{bot.name}</li>
					))}
				</ul>
			</>
		);
	}

	it("matches what is typed in any field, ignoring case and surrounding spaces", async () => {
		render(<FilteredBots />);

		fireEvent.change(screen.getByRole("searchbox"), { target: { value: "  ROWAN " } });

		await waitFor(() =>
			expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
				"Inbox Sorter",
			]),
		);
	});
});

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
