import { fn } from "storybook/test";
import preview from "#storybook/preview";
import { StepBackButton } from "./step-back-button.tsx";

const meta = preview.meta({
	title: "Primitives/Step Back Button",
	component: StepBackButton,
	args: { onClick: fn() },
});

/** Above a step's content, at the start of the line. */
export const Default = meta.story({});

/** While the step saves, so the member can't leave halfway through. */
export const Disabled = meta.story({ args: { disabled: true } });
