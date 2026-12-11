import { expect, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/ui/primitives/dialog.tsx";

const meta = preview.meta({
	title: "Primitives/Dialog/Changes",
	tags: ["ai-generated"],
});

/** A second dialog dims the dialog that opened it. */
export const NestedBackdrop = meta.story({
	render: () => (
		<Dialog>
			<DialogTrigger render={<Button />}>Manage providers</DialogTrigger>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>Manage providers</DialogTitle>
					<DialogDescription>
						Every provider you connect offers its models to the bots in this workspace.
					</DialogDescription>
				</DialogHeader>
				<p>Anthropic has 6 models enabled.</p>
				<p>OpenAI has 3 models enabled.</p>
				<p>Ollama connects to localhost.</p>
				<Dialog>
					<DialogTrigger render={<Button variant="outline" />}>Disconnect Anthropic</DialogTrigger>
					<DialogContent showCloseButton={false}>
						<DialogHeader>
							<DialogTitle>Disconnect Anthropic?</DialogTitle>
							<DialogDescription>
								Bots using its models stop answering until you connect another provider.
							</DialogDescription>
						</DialogHeader>
						<DialogFooter>
							<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
						</DialogFooter>
					</DialogContent>
				</Dialog>
			</DialogContent>
		</Dialog>
	),
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Manage providers" }));
		const outerDialog = await screen.findByRole("dialog", { name: "Manage providers" });
		await userEvent.click(screen.getByRole("button", { name: "Disconnect Anthropic" }));
		const innerDialog = await screen.findByRole("dialog", { name: "Disconnect Anthropic?" });

		await waitFor(async () => {
			const { x, y, width, height } = innerDialog.getBoundingClientRect();
			const layers = innerDialog.ownerDocument.elementsFromPoint(x + width / 2, y + height / 2);
			await expect(layers).toContain(innerDialog);
			await expect(layers).toContain(outerDialog);
			const backdrop = layers
				.slice(layers.indexOf(innerDialog) + 1, layers.indexOf(outerDialog))
				.find((element) => element.matches('[data-slot="dialog-overlay"]'));

			await expect(backdrop).toBeVisible();
		});
	},
});
