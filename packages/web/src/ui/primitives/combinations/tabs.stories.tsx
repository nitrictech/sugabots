import preview from "#storybook/preview";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/primitives/tabs.tsx";

const meta = preview.meta({
	title: "Primitives/Tabs/Combinations",
	tags: ["ai-generated"],
});

export const VerticalProjectTabs = meta.story({
	name: "Vertical project tabs with content alongside",
	render: () => (
		<div className="max-w-md">
			<Tabs orientation="vertical" defaultValue="overview">
				<TabsList aria-label="Board Update">
					<TabsTrigger value="overview">Overview</TabsTrigger>
					<TabsTrigger value="bots">Bots</TabsTrigger>
					<TabsTrigger value="files">Files</TabsTrigger>
				</TabsList>
				<TabsContent value="overview">
					Ledger prepares the monthly board update in this project.
				</TabsContent>
				<TabsContent value="bots">Ledger and Briefing work on Board Update.</TabsContent>
				<TabsContent value="files">The latest draft is saved in board-update.md.</TabsContent>
			</Tabs>
		</div>
	),
});
