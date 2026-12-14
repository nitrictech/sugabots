import { botColorVariables } from "@sugabots/avatars";
import preview from "#storybook/preview";
import { LiveDot } from "./live-dot.tsx";

const meta = preview.meta({
	title: "Product/Live Dot",
	component: LiveDot,
});

/** The paragraph describes the activity and supplies the dot's color with `botColorVariables`. */
export const Default = meta.story({
	render: () => (
		<p className="flex items-center gap-2" style={botColorVariables("sky")}>
			<LiveDot /> Release Desk is using its browser
		</p>
	),
});
