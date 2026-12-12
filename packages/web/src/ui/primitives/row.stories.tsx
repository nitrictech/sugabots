import preview from "#storybook/preview";
import { Badge } from "./badge.tsx";
import { Button } from "./button.tsx";
import { Row } from "./layout.tsx";

const meta = preview.meta({
	title: "Primitives/Row",
	component: Row,
});

/** Keep related actions together at the end of a form. */
export const Actions = meta.story({
	args: {
		gap: 2,
		justify: "end",
		children: (
			<>
				<Button variant="outline">Cancel</Button>
				<Button>Save changes</Button>
			</>
		),
	},
});

/** Let tags flow onto another line when space is limited. */
export const Wrapping = meta.story({
	args: {
		gap: 2,
		wrap: true,
		className: "max-w-64",
		children: (
			<>
				<Badge variant="secondary">Customer research</Badge>
				<Badge variant="secondary">Feedback</Badge>
				<Badge variant="secondary">Interview notes</Badge>
				<Badge variant="secondary">Reports</Badge>
			</>
		),
	},
});
