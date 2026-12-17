import { expect, fn, screen, waitFor } from "storybook/test";
import preview from "#storybook/preview";
import {
	acmeRequest,
	boardPackFailed,
	brandGuideUploading,
	callRecordingTooLarge,
	installerRefused,
	pipelineSheet,
	pricingPageReady,
	pricingPageUploading,
	signedOrderForm,
} from "./attachment-story-fixtures.test-support.ts";
import { AttachmentChip } from "./ComposerAttachments.tsx";

const meta = preview.meta({
	title: "Product/AttachmentChip",
	component: AttachmentChip,
	tags: ["ai-generated"],
	args: { attachment: acmeRequest, onRemove: fn(), onRetry: fn() },
	decorators: [
		(Story) => (
			<ul aria-label="Attached files" className="flex">
				<Story />
			</ul>
		),
	],
});

/** Upload progress stays visible beside the percentage. */
export const ImageUploading = meta.story({
	args: { attachment: pricingPageUploading },
	play: async ({ canvas }) => {
		await expect(canvas.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "64");
		await expect(canvas.getByText("64%")).toBeVisible();
	},
});

/** Files without a preview keep their extension beside the shortened name. */
export const FileUploading = meta.story({ args: { attachment: brandGuideUploading } });

/** In a new chat, files wait for the first message before uploading. */
export const Queued = meta.story({
	args: { attachment: { ...acmeRequest, upload: { state: "queued" } } },
	play: async ({ canvas }) => {
		await expect(canvas.getByText("Ready to send")).toBeVisible();
		await expect(canvas.queryByRole("progressbar")).not.toBeInTheDocument();
	},
});

/** The picture fills the tile without a caption. Remove still names the image. */
export const ImageReady = meta.story({ args: { attachment: pricingPageReady } });

/** A document shows its type, name and size. */
export const PdfReady = meta.story({});

export const SheetReady = meta.story({ args: { attachment: pipelineSheet } });

/** Too large to upload, which is checked first, so nothing was sent. Remove is all it offers. */
export const TooLarge = meta.story({
	args: { attachment: callRecordingTooLarge },
	play: async ({ canvas }) => {
		await expect(canvas.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
	},
});

/** An upload that failed but could work if tried again: Retry starts it again on the same chip. */
export const UploadFailed = meta.story({
	args: { attachment: boardPackFailed },
	play: async ({ args, canvas, userEvent }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Retry q3-board-pack-v2.pdf" }));
		await expect(args.onRetry).toHaveBeenCalledOnce();
	},
});

/** A file the API refused for what it is: trying again would fail the same way, so only remove is offered. */
export const Refused = meta.story({
	args: { attachment: installerRefused },
	play: async ({ canvas }) => {
		await expect(canvas.queryByRole("button", { name: /Retry/ })).not.toBeInTheDocument();
		await expect(
			canvas.getByRole("button", { name: "Remove setup-helper.exe" }),
		).toBeInTheDocument();
	},
});

/** Hover the shortened name for the full filename. Tab goes straight to Remove. */
export const LongName = meta.story({
	args: { attachment: signedOrderForm },
	play: async ({ args, canvas, userEvent }) => {
		const name = canvas.getByText(/^northwind-labs/);
		await userEvent.hover(name);
		await waitFor(() =>
			expect(screen.getByText("northwind-labs-signed-order-form.pdf")).toBeVisible(),
		);
		await userEvent.unhover(name);
		await userEvent.tab();
		const remove = canvas.getByRole("button", {
			name: "Remove northwind-labs-signed-order-form.pdf",
		});
		await expect(remove).toHaveFocus();
		await userEvent.keyboard("{Enter}");
		await expect(args.onRemove).toHaveBeenCalledOnce();
	},
});
