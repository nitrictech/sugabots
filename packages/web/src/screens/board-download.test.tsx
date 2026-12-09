import type { WrittenFile } from "@sugabots/contracts";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { InRoute } from "@/lib/route.test-support.tsx";
import { TooltipProvider } from "@/ui/tooltip.tsx";
import { FileStageView } from "./Files.tsx";

it.each([undefined, 2])("downloads a board ZIP for requested version %s", async (version) => {
	const at = "2026-01-20T00:00:00.000Z";
	const file: WrittenFile = {
		id: "0199a3a0-0000-7000-8000-0000000000b6",
		chatId: null,
		kind: "board",
		title: "Designs",
		version: 2,
		createdBy: null,
		createdAt: at,
		updatedAt: at,
		shownVersion: { number: 2, author: null, createdAt: at },
		content: '{"artboards":[]}',
	};
	const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
	render(
		<TooltipProvider>
			<InRoute>
				<FileStageView
					file={file}
					version={version}
					versions={[file.shownVersion]}
					now={new Date(at)}
					onVersionChange={() => {}}
					onClose={() => {}}
				/>
			</InRoute>
		</TooltipProvider>,
	);
	fireEvent.click(await screen.findByRole("button", { name: "Export" }));
	fireEvent.click(await screen.findByRole("menuitem", { name: /^HTML \(\.zip\)/ }));
	expect(click).toHaveBeenCalledTimes(1);
	const href = new URL((click.mock.contexts[0] as HTMLAnchorElement).href);
	expect(href.pathname).toMatch(new RegExp(`/files/${file.id}/board\\.zip$`));
	expect(href.search).toBe(version === undefined ? "" : `?version=${version}`);
});
