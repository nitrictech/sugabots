import preview from "#storybook/preview";
import { PrivateMark } from "./private-mark.tsx";

const meta = preview.meta({
	title: "Custom/Private Mark",
	component: PrivateMark,
});

export const Default = meta.story({
	render: () => (
		<div className="flex items-center gap-2">
			<span>Compensation Planning</span>
			<PrivateMark />
		</div>
	),
});
