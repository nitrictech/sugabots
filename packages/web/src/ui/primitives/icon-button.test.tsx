import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IconButton } from "@/ui/primitives/icon-button.tsx";
import { TooltipProvider } from "@/ui/primitives/tooltip.tsx";

afterEach(cleanup);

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
