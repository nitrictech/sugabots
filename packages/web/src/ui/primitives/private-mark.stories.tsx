import preview from "#storybook/preview";
import { PrivateMark } from "./private-mark.tsx";

const meta = preview.meta({
	title: "Primitives/Private Mark/Examples",
	component: PrivateMark,
});

/** Keep the lock beside the project name when there's little room for a status label. */
export const Default = meta.story({
	render: () => (
		<div className="flex items-center gap-2">
			<span>Compensation Planning</span>
			<PrivateMark />
		</div>
	),
});
