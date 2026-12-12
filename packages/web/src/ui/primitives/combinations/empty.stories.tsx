import { FolderOpenIcon } from "lucide-react";
import preview from "#storybook/preview";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/ui/primitives/empty.tsx";

const meta = preview.meta({
	title: "Primitives/Empty/Combinations",
	tags: ["ai-generated"],
});

export const CenteredInProjectFiles = meta.story({
	name: "Empty project files centered in a fixed-height area",
	render: () => (
		<div className="flex h-96 flex-col">
			<Empty>
				<EmptyHeader>
					<EmptyMedia variant="icon">
						<FolderOpenIcon />
					</EmptyMedia>
					<EmptyTitle>No project files yet</EmptyTitle>
					<EmptyDescription>
						Add the source files Ledger needs to prepare the board update.
					</EmptyDescription>
				</EmptyHeader>
				<EmptyContent>
					<Button>Upload files</Button>
				</EmptyContent>
			</Empty>
		</div>
	),
});
