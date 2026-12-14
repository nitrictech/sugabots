import { CircleAlertIcon, InfoIcon } from "lucide-react";
import preview from "#storybook/preview";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";

const meta = preview.meta({
	title: "Primitives/Alert/Combinations",
	tags: ["ai-generated"],
});

export const FailedRun = meta.story({
	name: "Failed run with details button",
	render: () => (
		<div className="max-w-2xl">
			<Alert variant="destructive">
				<CircleAlertIcon />
				<AlertTitle>Ledger couldn't finish the run</AlertTitle>
				<AlertDescription>
					OpenRouter didn't accept the workspace's API key. A workspace admin can update it in
					Models.
				</AlertDescription>
				<AlertAction>
					<Button size="sm" variant="outline">
						View run
					</Button>
				</AlertAction>
			</Alert>
		</div>
	),
});

export const CompletedRun = meta.story({
	name: "Completed run with details button",
	render: () => (
		<div className="max-w-2xl">
			<Alert>
				<InfoIcon />
				<AlertTitle>Board Update is ready</AlertTitle>
				<AlertDescription>Ledger saved the latest draft to the project.</AlertDescription>
				<AlertAction>
					<Button size="sm" variant="outline">
						View run
					</Button>
				</AlertAction>
			</Alert>
		</div>
	),
});
