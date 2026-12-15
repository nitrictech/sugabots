import type { ChatContext } from "@sugabots/contracts";
import { expect } from "storybook/test";
import preview from "#storybook/preview";
import { Surface } from "@/ui/primitives/surface.tsx";
import { ContextMeter } from "./ContextMeter.tsx";

const context = (usedTokens: number, compactedAt: string | null = null): ChatContext => ({
	usedTokens,
	measuredAt: "2026-09-28T09:05:00.000Z",
	windowTokens: 256_000,
	compactionLineTokens: 179_200,
	compactedAt,
});

const meta = preview.meta({
	title: "Product/ContextMeter",
	component: ContextMeter,
	tags: ["ai-generated"],
	args: { context: context(48_200) },
	decorators: [
		(Story) => (
			<Surface variant="muted" radius="xl" border className="w-80 overflow-hidden">
				<Story />
			</Surface>
		),
	],
});

/** Filling is a chat well short of the line, where the bot still reads all of it. */
export const Filling = meta.story({
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("meter", { name: "Short-term memory used" })).toHaveAttribute(
			"aria-valuenow",
			"19",
		);
		await expect(canvas.queryByText(/tokens/)).toBeNull();
	},
});

/** PastTheLine is a chat the latest reply took over the line, so it is being compacted. */
export const PastTheLine = meta.story({
	args: { context: context(186_400) },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("meter", { name: "Short-term memory used" })).toHaveAttribute(
			"aria-valuenow",
			"73",
		);
	},
});

/**
 * CompactedSinceMeasured is a chat compacted after its latest reply, so the
 * figure is out of date until the next one and the bar fades.
 */
export const CompactedSinceMeasured = meta.story({
	args: { context: context(186_400, "2026-09-28T09:06:00.000Z") },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("meter", { name: "Short-term memory used" })).toHaveAttribute(
			"aria-valuenow",
			"73",
		);
	},
});
