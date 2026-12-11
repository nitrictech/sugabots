import { expect, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { Button } from "./button.tsx";
import { useToastActions } from "./toast.tsx";

function ShowNotice(props: {
	type: "loading" | "success" | "warning" | "error";
	title: string;
	description: string;
}) {
	const { add } = useToastActions();
	return (
		<Button
			onClick={() =>
				add({ ...props, priority: props.type === "error" ? "high" : "low", timeout: 0 })
			}
		>
			Show notice
		</Button>
	);
}

const meta = preview.meta({
	title: "Primitives/To replace/Toast",
	component: ShowNotice,
	args: {
		type: "loading",
		title: "QuarterlyMarketingPresentationWithSpeakerNotes.pptx",
		description: "Importing",
	},
	play: async ({ args, canvas, canvasElement, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Show notice" }));
		const page = within(canvasElement.ownerDocument.body);
		const notice = await page.findByRole(args.type === "error" ? "alertdialog" : "dialog", {
			name: args.title,
		});
		await expect(notice).toHaveTextContent(args.description);
		await waitFor(() =>
			expect(within(notice).getByRole("button", { name: "Dismiss" })).toBeVisible(),
		);
	},
});

export const Loading = meta.story({});
export const Success = meta.story({ args: { type: "success", description: "Imported" } });
export const Warning = meta.story({
	args: {
		type: "warning",
		title: "Imported Roadmap.pptx",
		description: "1 image in the PowerPoint file was left out.",
	},
});
export const Failure = meta.story({
	args: {
		type: "error",
		title: "Nothing was imported",
		description: "Couldn't read this file as a Word document.",
	},
});
