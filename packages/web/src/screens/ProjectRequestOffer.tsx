import {
	ASK_IN_PROJECT_TOOL,
	type Message,
	type Project,
	type ProjectRequest,
	type ProjectResource,
	projectRequestSchema,
} from "@sugabots/contracts";
import type { InputOf, OutputOf } from "@sugabots/contracts/operations";
import { queryOptions, useQueries, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Effect, Option, Schema } from "effect";
import { type FormEvent, useId, useState } from "react";
import { client } from "@/api.ts";
import { useChatStarter } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { historyEntryKey } from "@/lib/history-trail.ts";
import { projectComputerLink, projectConnectorsLink } from "@/lib/links.ts";
import { useProjects } from "@/lib/projects.ts";
import { useNavigateToOwnerPage } from "@/lib/resource-owner.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Card, CardContent, CardFooter } from "@/ui/primitives/card.tsx";
import { Checkbox } from "@/ui/primitives/checkbox.tsx";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/ui/primitives/field.tsx";
import { NativeSelect, NativeSelectOption } from "@/ui/primitives/native-select.tsx";
import { Textarea } from "@/ui/primitives/textarea.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { FILE_KINDS } from "./file-kinds.tsx";

type ReviewedFile = NonNullable<InputOf<"chats.startProjectChat">["fileCopies"]>[number];

/** What a refused request reads again. */
const REVIEW_KEY = "request-review";

/** The bots that can use what a request needs in a project. The server checks again on Send. */
function ableBotsQuery(projectId: string, needs: ProjectResource) {
	const params = { projectId };
	return queryOptions({
		queryKey: [REVIEW_KEY, projectId, needs],
		staleTime: 0,
		queryFn: ({ signal }) =>
			Effect.runPromise(
				Effect.gen(function* () {
					const listed = yield* client.api.projects.listBots({ params });
					const bots = listed.filter((bot) => bot.model !== null);
					if (needs.kind === "computer") return bots.filter((bot) => bot.usesComputer !== false);
					const connectors = yield* client.api.connectors.list({ params });
					const grants = yield* client.api.connectors.listProjectBots({ params });
					const name = needs.name.toLowerCase();
					const usable = connectors.filter(
						(one) => one.enabled !== false && one.name.toLowerCase() === name,
					);
					return bots.filter((bot) =>
						grants.some(
							({ id, botId, on }) => on && botId === bot.id && usable.some((one) => one.id === id),
						),
					);
				}),
				{ signal },
			),
	});
}

function fileSourceQuery(fileId: string) {
	return queryOptions({
		queryKey: [REVIEW_KEY, "file", fileId],
		staleTime: 0,
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.files.readWritten({ params: { fileId } }), { signal }),
	});
}

/**
 * Under a bot's reply in a direct chat, opens its suggested request as a
 * private draft. Nothing reaches a project until the member sends it.
 */
export function ProjectRequestOffer({
	request: { message, needs, files = [], project: name },
	offeredBy,
}: {
	request: ProjectRequest;
	/** The bot in the direct chat, asked in the project too when it can help there. */
	offeredBy: string;
}) {
	const id = useId();
	const [open, setOpen] = useState(false);
	const [draft, setDraft] = useState(message);
	const [chosenId, setChosenId] = useState<string>();
	const [reviewed, setReviewed] = useState<Readonly<Record<string, ReviewedFile | undefined>>>({});
	const [failure, setFailure] = useState<unknown>();
	const chats = useChatStarter();
	const queries = useQueryClient();
	const router = useRouter();
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const projects = (useProjects().data ?? []).filter((project) => project.isMember);
	const able = useQueries({
		queries: open && needs ? projects.map((project) => ableBotsQuery(project.id, needs)) : [],
	});
	const sources = useQueries({ queries: open ? files.map(fileSourceQuery) : [] });
	// Only a tick on what is shown now counts, so a changed file needs another.
	const fileCopies = sources.flatMap(({ data, isError }) =>
		data && !isError && isSameReview(reviewed[data.fileId], data)
			? [{ fileId: data.fileId, title: data.title, revision: data.revision }]
			: [],
	);
	const isNamed = ({ name: other, slug }: Project) =>
		[other.toLowerCase(), slug].includes(name?.toLowerCase() ?? "");
	const destinations = projects.map((project, index) => {
		const bots = able[index]?.data ?? [];
		const bot =
			bots.find((one) => one.id === offeredBy) ??
			bots.find((one) => one.id === project.leadBotId) ??
			bots[0];
		return { project, bot, able: !needs || bot !== undefined };
	});
	const named = destinations.filter(({ project }) => isNamed(project));
	const onlyNamed = named.length === 1 ? named[0] : undefined;
	const chosen = chosenId ? destinations.find(({ project }) => project.id === chosenId) : onlyNamed;
	const choices = destinations.filter((one) => one.able || one === chosen || named.includes(one));
	const checking = able.some((query) => query.isPending);
	const resource = needs?.kind === "connector" ? needs.name : "the computer";

	async function send(event: FormEvent) {
		event.preventDefault();
		if (!chosen) return;
		setFailure(undefined);
		const { project, bot } = chosen;
		const sentFrom = historyEntryKey(router);
		const started = await chats.start({
			projectId: project.id,
			draft: bot ? `@${bot.handle} ${draft}` : draft,
			request: {
				...(needs && bot && { requires: { botId: bot.id, resource: needs } }),
				fileCopies,
			},
		});
		if (started.outcome === "refused") {
			setFailure(started.failure);
			void queries.invalidateQueries({ queryKey: [REVIEW_KEY] });
		}
		// Somebody who went elsewhere while it was sent stays there.
		if (started.outcome === "started" && historyEntryKey(router) === sentFrom)
			await navigateToOwnerPage({ project }, { page: "chat", chatId: started.chatId });
	}

	if (!open)
		return (
			<Button variant="outline" size="sm" className="mt-1 ml-2" onClick={() => setOpen(true)}>
				Ask in {onlyNamed?.project.name ?? name ?? "a project"}
			</Button>
		);
	return (
		<form aria-label="Ask in a project" onSubmit={send} className="mt-1 w-full max-w-2xl">
			<Card size="sm">
				<CardContent>
					<FieldGroup>
						<Field>
							<FieldLabel htmlFor={`${id}-project`}>Project</FieldLabel>
							<NativeSelect
								id={`${id}-project`}
								value={chosen?.project.id ?? ""}
								disabled={checking || chats.isPending}
								onChange={(event) => setChosenId(event.target.value)}
							>
								<NativeSelectOption value="" disabled>
									Choose a project
								</NativeSelectOption>
								{choices.map(({ project }) => (
									<NativeSelectOption key={project.id} value={project.id}>
										{project.name} (/{project.slug})
									</NativeSelectOption>
								))}
							</NativeSelect>
							<FieldDescription role="status">
								{checking
									? "Checking your projects…"
									: !chosen && choices.length > 0
										? "Choose where to send this."
										: chosen?.able
											? `${chosen.bot ? `${chosen.bot.name} will reply. ` : ""}Current and future members of ${chosen.project.name} can read this message and any reply. The rest of your direct chat stays private.`
											: able.some((query) => query.isError)
												? "Couldn't check every project. Reload to try again."
												: projects.length === 0
													? "You aren't in any projects."
													: `No bot in ${chosen?.project.name ?? "your projects"} has access to ${resource}. A project Manager can give a bot access in project settings.`}
							</FieldDescription>
							{chosen && !checking && !chosen.able && needs && (
								<SettingsLink project={chosen.project} needs={needs} />
							)}
						</Field>
						<Field>
							<FieldLabel htmlFor={`${id}-message`}>Message</FieldLabel>
							<Textarea
								id={`${id}-message`}
								value={draft}
								disabled={chats.isPending}
								onChange={(event) => setDraft(event.target.value)}
							/>
						</Field>
						{files.map((fileId, index) => (
							<FileToShare
								key={fileId}
								file={sources[index]?.data}
								failed={sources[index]?.isError ?? false}
								disabled={chats.isPending}
								checked={fileCopies.some((one) => one.fileId === fileId)}
								onReview={(file) => setReviewed((before) => ({ ...before, [fileId]: file }))}
							/>
						))}
					</FieldGroup>
					{failure !== undefined && <Alert variant="destructive">{failureMessage(failure)}</Alert>}
				</CardContent>
				<CardFooter className="justify-end gap-2">
					<Button
						type="button"
						variant="secondary"
						size="sm"
						disabled={chats.isPending}
						onClick={() => setOpen(false)}
					>
						Cancel
					</Button>
					<Button
						type="submit"
						size="sm"
						disabled={checking || !chosen?.able || !draft.trim() || chats.isPending}
					>
						{chats.isPending ? "Sending…" : "Send"}
					</Button>
				</CardFooter>
			</Card>
		</form>
	);
}

/** Where whoever manages the project gives a bot what the request needs; nothing for anyone else. */
function SettingsLink({ project, needs }: { project: Project; needs: ProjectResource }) {
	const { manageConnectors, manageComputer } = project.permissions.resources;
	const forConnector = needs.kind === "connector";
	if (forConnector ? !manageConnectors : !manageComputer) return null;
	return (
		<Link
			{...(forConnector ? projectConnectorsLink(project) : projectComputerLink(project))}
			className={buttonVariants({ variant: "outline", size: "sm" })}
		>
			Open project settings
		</Link>
	);
}

const isSameReview = (one: ReviewedFile | undefined, other: ReviewedFile) =>
	one?.title === other.title && one.revision === other.revision;

/** A file as it would be shared now, whole. Ticking it shares what is shown. */
function FileToShare({
	file,
	failed,
	disabled,
	checked,
	onReview,
}: {
	file: OutputOf<"files.readWritten"> | undefined;
	failed: boolean;
	disabled: boolean;
	checked: boolean;
	onReview: (file: ReviewedFile | undefined) => void;
}) {
	const id = useId();
	if (!file || failed)
		return <Text tone="muted">{failed ? "A file couldn't be read." : "Loading file…"}</Text>;
	const { fileId, title, kind, content, version } = file;
	const { Full } = FILE_KINDS[kind];
	return (
		<Field>
			<Field orientation="horizontal">
				<Checkbox
					id={id}
					disabled={disabled}
					checked={checked}
					onCheckedChange={(ticked) => onReview(ticked ? file : undefined)}
				/>
				<FieldLabel htmlFor={id}>Share a copy of {title}</FieldLabel>
			</Field>
			<section
				aria-label={title}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a long file scrolls, so the keyboard has to reach it.
				tabIndex={0}
				className="max-h-96 overflow-y-auto"
			>
				{/* A page can draw anything, so only its source is shown. */}
				{kind !== "html" && <Full title={title} content={content} at={{ fileId, version }} />}
				<pre className="m-0 wrap-anywhere whitespace-pre-wrap">{content}</pre>
			</section>
		</Field>
	);
}

const decodeRequest = Schema.decodeUnknownOption(projectRequestSchema);

/** The requests a bot's message offered with `ask_in_project`, in order. */
export function requestsOfferedBy(message: Message): { id: string; request: ProjectRequest }[] {
	return message.parts.flatMap((part) => {
		if (part.type !== "tool_call" || part.tool !== ASK_IN_PROJECT_TOOL) return [];
		if (part.status !== "completed") return [];
		const request = Option.getOrUndefined(decodeRequest(part.input));
		return request ? [{ id: part.id, request }] : [];
	});
}
