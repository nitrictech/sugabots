import {
	CalculatorIcon,
	FileTextIcon,
	MoreHorizontalIcon,
	SearchIcon,
	Trash2Icon,
} from "lucide-react";
import preview from "#storybook/preview";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import {
	Card,
	CardAction,
	CardContent,
	CardDescription,
	CardFooter,
	CardHeader,
	CardTitle,
} from "@/ui/primitives/card.tsx";
import { EmptyMedia } from "@/ui/primitives/empty.tsx";
import { Field, FieldGroup, FieldLabel, FieldSeparator } from "@/ui/primitives/field.tsx";
import { Input } from "@/ui/primitives/input.tsx";
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from "@/ui/primitives/item.tsx";
import { Switch } from "@/ui/primitives/switch.tsx";
import { Table, TableBody, TableCell, TableRow } from "@/ui/primitives/table.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";

const meta = preview.meta({
	title: "Primitives/Card/Combinations",
	tags: ["ai-generated"],
});

const projectBots = [
	{ name: "Ledger", description: "Month-end reporting", icon: CalculatorIcon },
	{ name: "Briefing", description: "Board communications", icon: FileTextIcon },
	{ name: "Scout", description: "Market research", icon: SearchIcon },
];

export const BotTable = meta.story({
	name: "Bot list with a header button and row actions",
	render: () => (
		<div className="max-w-md">
			<Card>
				<CardHeader>
					<CardTitle>Project bots</CardTitle>
					<CardDescription>Bots working on Board Update.</CardDescription>
					<CardAction>
						<Button variant="outline" size="sm">
							New bot
						</Button>
					</CardAction>
				</CardHeader>
				<CardContent>
					<Table aria-label="Bots in Board Update">
						<TableBody>
							{projectBots.map(({ name, description, icon: Icon }) => (
								<TableRow key={name}>
									<TableCell>
										<div className="flex items-center gap-2">
											<EmptyMedia variant="icon">
												<Icon />
											</EmptyMedia>
											<ItemContent>
												<ItemTitle>{name}</ItemTitle>
												<ItemDescription>{description}</ItemDescription>
											</ItemContent>
										</div>
									</TableCell>
									<TableCell>
										<div className="flex justify-end">
											<Button
												variant="ghost"
												size="icon-sm"
												aria-label={`More options for ${name}`}
											>
												<MoreHorizontalIcon />
											</Button>
										</div>
									</TableCell>
								</TableRow>
							))}
						</TableBody>
					</Table>
				</CardContent>
			</Card>
		</div>
	),
});

export const ProjectSettings = meta.story({
	name: "Project settings with separated fields and a delete link",
	render: () => (
		<div className="max-w-md">
			<Card>
				<CardHeader>
					<CardTitle>Project settings</CardTitle>
				</CardHeader>
				<CardContent>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor="card-project-name">Project name</FieldLabel>
							<Input id="card-project-name" defaultValue="Board Update" />
						</Field>
						<FieldSeparator />
						<Field>
							<FieldLabel htmlFor="card-project-description">Description</FieldLabel>
							<Textarea
								id="card-project-description"
								defaultValue="Prepare the monthly report for the board."
							/>
						</Field>
						<FieldSeparator />
						<Field orientation="horizontal">
							<FieldLabel htmlFor="card-project-notifications">Run notifications</FieldLabel>
							<Switch id="card-project-notifications" defaultChecked />
						</Field>
					</FieldGroup>
				</CardContent>
				<CardFooter>
					<Item variant="muted" render={<a href="#delete-project" />}>
						<ItemMedia>
							<Badge variant="destructive" aria-hidden="true">
								<Trash2Icon />
							</Badge>
						</ItemMedia>
						<ItemContent>
							<ItemTitle>Delete project</ItemTitle>
						</ItemContent>
					</Item>
				</CardFooter>
			</Card>
		</div>
	),
});
