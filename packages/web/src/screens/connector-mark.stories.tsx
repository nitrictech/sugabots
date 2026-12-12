import { Globe } from "lucide-react";
import preview from "#storybook/preview";
import { ConnectorMark } from "./connector-mark.tsx";

const meta = preview.meta({
	title: "Product/Connector Mark",
	component: ConnectorMark,
});

export const Default = meta.story({
	render: () => (
		<div className="flex items-center gap-2">
			<ConnectorMark markId="slack" name="Slack" />
			Slack
		</div>
	),
});

export const MarkIdAndName = meta.story({
	name: "markId / name",
	render: () => (
		<div className="grid gap-2">
			<div className="flex items-center gap-2">
				<ConnectorMark markId="github" name="GitHub" />
				GitHub
			</div>
			<div className="flex items-center gap-2">
				<ConnectorMark markId="team-wiki" name="Team Wiki" />
				Team Wiki
			</div>
		</div>
	),
});

export const Icon = meta.story({
	name: "icon",
	render: () => (
		<div className="flex items-center gap-2">
			<ConnectorMark icon={Globe} name="Network access" />
			Network access
		</div>
	),
});

export const Size = meta.story({
	name: "size",
	render: () => (
		<ul aria-label="GitHub connector mark sizes" className="flex flex-wrap items-end gap-3">
			{(["xs", "md", "sm", "tile", "default", "lg"] as const).map((size) => (
				<li className="grid justify-items-center gap-1" key={size}>
					<ConnectorMark markId="github" name="GitHub" size={size} />
					{size}
				</li>
			))}
		</ul>
	),
});
