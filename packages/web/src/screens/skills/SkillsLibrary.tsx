import type { SkillSummary } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { BookOpen, Plus, Search } from "lucide-react";
import { useState } from "react";
import { ownAssistants, useBots } from "@/lib/bots.ts";
import { skillLink, writeSkillLink } from "@/lib/links.ts";
import { useSession } from "@/lib/session.ts";
import { useSkills } from "@/lib/skills.ts";
import { useWorkspaceRole } from "@/lib/workspace.ts";
import { AskPersonalAssistant } from "@/screens/AskPersonalAssistant.tsx";
import { DirectoryBody, ListTime, Page } from "@/shell/Page.tsx";
import { Button } from "@/ui/button.tsx";
import { Card, CardContent, CardDescription, CardHeader } from "@/ui/card.tsx";
import { Checkbox } from "@/ui/checkbox.tsx";
import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog.tsx";
import { DropdownMenuItem } from "@/ui/dropdown-menu.tsx";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/ui/empty.tsx";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/ui/input-group.tsx";
import { Item, ItemActions, ItemContent, ItemTitle } from "@/ui/item.tsx";
import { Skeleton } from "@/ui/skeleton.tsx";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/ui/table.tsx";
import { ToggleGroup, ToggleGroupItem } from "@/ui/toggle-group.tsx";
import { DeleteSkills } from "./DeleteSkills.tsx";
import {
	SkillActions,
	SkillFailure,
	SkillNameCell,
	SkillVisibilityBadge,
	UsedByCell,
} from "./SkillRows.tsx";

const DELETE_LIMIT = 100;

export function SkillsLibrary({ workspace }: { workspace: string }) {
	const library = useSkills();
	const { bots } = useBots();
	const [assistant] = ownAssistants(bots);
	const memberId = useSession().member?.id;
	const role = useWorkspaceRole();
	const canCreate = role !== undefined && role !== "viewer";
	const [newSkill, setNewSkill] = useState(false);
	const [mineOnly, setMineOnly] = useState(false);
	const [search, setSearch] = useState("");
	const [selection, setSelection] = useState<string[]>([]);
	const [deleting, setDeleting] = useState<readonly SkillSummary[]>();
	const roster = new Map(bots?.map((bot) => [bot.id, bot]));
	const skills = library.data ?? [];
	const mySkills = skills.filter(({ createdBy }) => createdBy?.id === memberId);
	const term = search.trim().toLowerCase();
	const rows = (mineOnly ? mySkills : skills).filter(
		({ name, description }) => name.includes(term) || description.toLowerCase().includes(term),
	);
	const selectable = rows.filter(({ permissions }) => permissions.delete);
	const selected = selectable.filter(({ id }) => selection.includes(id));
	const selectAll = selectable.slice(0, DELETE_LIMIT);
	const allSelected = selectAll.length > 0 && selectAll.every(({ id }) => selection.includes(id));

	return (
		<Page
			title="Skills"
			place={{ kind: "tab" }}
			actions={
				canCreate && (
					<Button onClick={() => setNewSkill(true)}>
						<Plus />
						New skill
					</Button>
				)
			}
		>
			<DirectoryBody>
				<CardDescription>
					Instructions for one kind of job, such as writing release notes. A bot reads a skill when
					the job comes up, and you can call one of a bot's skills in a chat with /.
				</CardDescription>
				{library.isPending ? (
					<Skeleton role="status" aria-label="Loading skills">
						&nbsp;
					</Skeleton>
				) : library.isError ? (
					<SkillFailure title="Couldn't load skills" error={library.error} />
				) : skills.length === 0 ? (
					<Empty>
						<EmptyHeader>
							<EmptyMedia variant="icon">
								<BookOpen />
							</EmptyMedia>
							<EmptyTitle>No skills yet</EmptyTitle>
							<EmptyDescription>Skills you can use will appear here.</EmptyDescription>
						</EmptyHeader>
					</Empty>
				) : (
					<Card>
						<CardHeader>
							{selected.length > 0 ? (
								<Item size="xs">
									<ItemContent>
										<ItemTitle aria-live="polite">{selected.length} selected</ItemTitle>
									</ItemContent>
									<ItemActions>
										<Button size="sm" variant="ghost" onClick={() => setSelection([])}>
											Clear
										</Button>
										<Button size="sm" variant="destructive" onClick={() => setDeleting(selected)}>
											Delete {selected.length} {selected.length === 1 ? "skill" : "skills"}
										</Button>
									</ItemActions>
								</Item>
							) : (
								<Item size="xs">
									<ToggleGroup
										variant="outline"
										spacing={0}
										aria-label="Filter skills"
										value={[mineOnly ? "mine" : "all"]}
										onValueChange={([value]) => {
											if (value) setMineOnly(value === "mine");
										}}
									>
										<ToggleGroupItem value="all">All {skills.length}</ToggleGroupItem>
										<ToggleGroupItem value="mine">Made by you {mySkills.length}</ToggleGroupItem>
									</ToggleGroup>
									<ItemContent>
										<InputGroup>
											<InputGroupInput
												type="search"
												aria-label="Search skills"
												placeholder="Search skills"
												value={search}
												onChange={(event) => setSearch(event.target.value)}
											/>
											<InputGroupAddon>
												<Search />
											</InputGroupAddon>
										</InputGroup>
									</ItemContent>
								</Item>
							)}
						</CardHeader>
						<CardContent>
							{rows.length === 0 ? (
								<Empty>
									<EmptyHeader>
										<EmptyTitle>No matching skills</EmptyTitle>
									</EmptyHeader>
								</Empty>
							) : (
								<Table aria-label="Skill library">
									<TableHeader>
										<TableRow>
											<TableHead>
												<Checkbox
													aria-label={
														selectable.length > DELETE_LIMIT
															? `Select up to ${DELETE_LIMIT} deletable skills`
															: "Select all deletable skills"
													}
													checked={allSelected}
													indeterminate={!allSelected && selected.length > 0}
													disabled={selectable.length === 0}
													onCheckedChange={(checked) =>
														setSelection(checked ? selectAll.map(({ id }) => id) : [])
													}
												/>
											</TableHead>
											<TableHead>Skill</TableHead>
											<TableHead>Visibility</TableHead>
											<TableHead>Used by</TableHead>
											<TableHead>Made by</TableHead>
											<TableHead>Updated</TableHead>
											<TableHead aria-label="Actions" />
										</TableRow>
									</TableHeader>
									<TableBody>
										{rows.map((skill) => {
											const checked = selected.some(({ id }) => id === skill.id);
											return (
												<TableRow key={skill.id} data-state={checked ? "selected" : undefined}>
													<TableCell>
														<Checkbox
															aria-label={`Select ${skill.name}`}
															checked={checked}
															disabled={
																!skill.permissions.delete ||
																(!checked && selected.length === DELETE_LIMIT)
															}
															onCheckedChange={(next) => {
																setSelection((ids) =>
																	next ? [...ids, skill.id] : ids.filter((id) => id !== skill.id),
																);
															}}
														/>
													</TableCell>
													<SkillNameCell skill={skill} />
													<TableCell>
														<SkillVisibilityBadge visibility={skill.visibility} />
													</TableCell>
													<UsedByCell usedBy={skill.usedBy} roster={roster} />
													<TableCell>
														{skill.createdBy?.id === memberId
															? "You"
															: (skill.createdBy?.name ?? "—")}
													</TableCell>
													<TableCell>
														<ListTime at={skill.updatedAt} />
													</TableCell>
													<TableCell>
														<SkillActions name={skill.name}>
															<DropdownMenuItem render={<Link {...skillLink(skill.id)} />}>
																Open
															</DropdownMenuItem>
															{skill.permissions.delete && (
																<DropdownMenuItem
																	variant="destructive"
																	onClick={() => setDeleting([skill])}
																>
																	Delete
																</DropdownMenuItem>
															)}
														</SkillActions>
													</TableCell>
												</TableRow>
											);
										})}
									</TableBody>
								</Table>
							)}
						</CardContent>
					</Card>
				)}
			</DirectoryBody>
			<Dialog open={newSkill} onOpenChange={setNewSkill}>
				<DialogContent>
					<DialogHeader>
						<DialogTitle>New skill</DialogTitle>
						<DialogDescription>
							{assistant
								? `Let ${assistant.name}, your Personal Assistant, write it with you.`
								: "Write the skill's instructions yourself."}
						</DialogDescription>
					</DialogHeader>
					{assistant && (
						<AskPersonalAssistant prompt="Help me write a skill. Ask me what job it is for and when a bot should use it, then create it." />
					)}
					<DialogFooter>
						<DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
						<Link {...writeSkillLink()} onClick={() => setNewSkill(false)}>
							Write it yourself
						</Link>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			{deleting && (
				<DeleteSkills
					workspace={workspace}
					skills={deleting}
					onClose={() => setDeleting(undefined)}
					onDeleted={() => {
						setSelection([]);
						setDeleting(undefined);
					}}
				/>
			)}
		</Page>
	);
}
