import preview from "#storybook/preview";
import { Stepper } from "./stepper.tsx";

const meta = preview.meta({
	title: "Primitives/Stepper",
	component: Stepper,
	tags: ["ai-generated"],
	args: { current: 1, total: 4 },
});

/** Steps start at one. The longer mark identifies the current step. */
export const First = meta.story({});

/** The steps on either side show how far the member has come and what remains. */
export const Middle = meta.story({ args: { current: 2 } });

/** Keep the last step visible until the member finishes it. */
export const Last = meta.story({ args: { current: 4 } });
