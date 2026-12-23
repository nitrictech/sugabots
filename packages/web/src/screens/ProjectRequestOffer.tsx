import {
	ASK_IN_PROJECT_TOOL,
	type BotParticipant,
	type Message,
	type Project,
	type ProjectRequest,
	type ProjectResource,
	projectRequestSchema,
} from "@sugabots/contracts";
import { isApiFailure } from "@sugabots/sdk";
import { queryOptions, useQueries, useQueryClient } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { Effect, Option, Schema } from "effect";
import { useState } from "react";
import { client } from "@/api.ts";
import { readStored, writeStored } from "@/lib/browser-storage.ts";
import { useChatStarter } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { historyEntryKey } from "@/lib/history-trail.ts";
import { projectComputerLink, projectConnectorsLink } from "@/lib/links.ts";
import { useProjects } from "@/lib/projects.ts";
import { useNavigateToOwnerPage } from "@/lib/resource-owner.tsx";
import { BotAvatar } from "@/shell/Bot.tsx";
import { ProjectInitial } from "@/shell/SidebarProject.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/ui/primitives/card.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { FileCardView } from "./FileCards.tsx";

const offerKey = (offerId: string) => ["project-request", offerId];

/** The bots that can use what a request needs in a project. The server checks again on Send. */
function ableBotsQuery(offerId: string, projectId: string, needs: ProjectResource) {
	const params = { projectId };
	return queryOptions({
		queryKey: [...offerKey(offerId), projectId, needs],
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

/** A file as the member reads it, so it is only read again once the server says it changed. */
function fileSourceQuery(offerId: string, fileId: string) {
	return queryOptions({
		queryKey: [...offerKey(offerId), "file", fileId],
		staleTime: "static",
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.files.readWritten({ params: { fileId } }), { signal }),
	});
}

/**
 * Under a bot's reply in a direct chat, the message and files it suggests the
 * member sends to a project. Nothing reaches the project until they choose Send.
 */
export function ProjectRequestOffer({
	id,
	request: { message, needs, files = [], project: wanted },
	offeredBy,
	previews,
	onOpenFile,
}: {
	/** The call that offered it. This browser remembers the answer, and the server sends it only once. */
	id: string;
	request: ProjectRequest;
	/** The bot in the direct chat, asked in the project too when it can help there. */
	offeredBy: BotParticipant;
	previews: boolean;
	onOpenFile: (fileId: string) => void;
}) {
	const answerKey = `project-request:${id}`;
	const [decided, setDecided] = useState<string>();
	const answer = decided ?? readStored(answerKey);
	const [failure, setFailure] = useState<unknown>();
	const chats = useChatStarter(answerKey);
	const queries = useQueryClient();
	const router = useRouter();
	const navigateToOwnerPage = useNavigateToOwnerPage();
	const projects = useProjects();
	const project = findProject(projects.data ?? [], wanted);
	const askable = !answer && project && needs ? [{ projectId: project.id, needs }] : [];
	const [able] = useQueries({
		queries: askable.map(({ projectId, needs }) => ableBotsQuery(id, projectId, needs)),
	});
	const sources = useQueries({
		queries: answer ? [] : files.map((fileId) => fileSourceQuery(id, fileId)),
	});

	if (answer)
		return (
			<div
				tabIndex={-1}
				ref={decided === "rejected" ? focusOnMount : undefined}
				className="mt-1 ml-2"
			>
				<Text as="p" size="sm" tone="muted">
					{answer === "sent" ? "Sent." : "Rejected."}
				</Text>
			</div>
		);
	if (!project)
		return projects.data ? (
			<Text as="p" size="sm" tone="muted" className="mt-1 ml-2">
				{offeredBy.name} suggested a message, but it isn't clear which of your projects it's for.
				Tell {offeredBy.name} which one.
			</Text>
		) : null;

	const bots = able?.data ?? [];
	const bot =
		bots.find((one) => one.id === offeredBy.id) ??
		bots.find((one) => one.id === project.leadBotId) ??
		bots[0];
	const nobodyCanHelp = able?.isSuccess && !bot;
	const loaded = sources.flatMap(({ data, isError }) => (data && !isError ? [data] : []));
	const unreadable = able?.isError || sources.some((source) => source.isError);
	const ready = !unreadable && (!needs || bot) && loaded.length === files.length;

	function decide(decision: string) {
		writeStored(answerKey, decision);
		setDecided(decision);
	}

	async function send(project: Project) {
		// Another tab may have answered since this was shown.
		const answered = readStored(answerKey);
		if (answered) return setDecided(answered);
		setFailure(undefined);
		const sentFrom = historyEntryKey(router);
		const started = await chats.start({
			projectId: project.id,
			retryKey: id,
			draft: bot ? `@${bot.handle} ${message}` : message,
			request: {
				...(needs && bot && { requires: { botId: bot.id, resource: needs } }),
				fileCopies: loaded.map(({ fileId, title, revision }) => ({ fileId, title, revision })),
			},
		});
		if (started.outcome === "refused") {
			const refusal = started.failure;
			const conflict = isApiFailure(refusal) && refusal._tag === "Conflict" ? refusal : undefined;
			// Only this offer uses its id as a retry key, so it was sent before, with another bot or file version.
			if (conflict?.error?._tag === "MessageRetryKeyConflict") return decide("sent");
			setFailure(refusal);
			if (conflict) {
				void queries.invalidateQueries({ queryKey: offerKey(id) });
				for (const source of sources) void source.refetch();
			}
		}
		if (started.outcome !== "started") return;
		decide("sent");
		// Somebody who went elsewhere while it was sent stays there.
		if (historyEntryKey(router) === sentFrom)
			await navigateToOwnerPage({ project }, { page: "chat", chatId: started.chatId });
	}

	const title = bot ? `Ask ${bot.name} in ${project.name}` : `Send to ${project.name}`;
	return (
		<section aria-label={title} className="mt-1 w-full max-w-md wrap-anywhere">
			<Card size="sm">
				<CardHeader>
					<Row gap={2.5}>
						<ProjectInitial project={project} size="row" />
						{bot && <BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={28} />}
						<Stack gap={0.5} className="min-w-0">
							<CardTitle>{title}</CardTitle>
							<Text size="xs" tone="muted">
								Sent as you. Anyone in {project.name}, now or later, can see it and any reply.
							</Text>
						</Stack>
					</Row>
				</CardHeader>
				<CardContent>
					<Stack gap={3}>
						<Text as="p" size="sm" className="whitespace-pre-wrap">
							{message}
						</Text>
						{loaded.map((file) => (
							<FileCardView
								key={file.fileId}
								file={file}
								content={file.content}
								// A page can draw anything, so it is only shown once opened.
								preview={previews && file.kind !== "html"}
								onOpen={() => onOpenFile(file.fileId)}
							/>
						))}
						{nobodyCanHelp && needs && (
							<>
								<Text as="p" size="sm" tone="muted">
									No bot in {project.name} has access to{" "}
									{needs.kind === "connector" ? needs.name : "the computer"}. A project Manager can
									give a bot access in project settings.
								</Text>
								<SettingsLink project={project} needs={needs} />
							</>
						)}
						{unreadable && (
							<Alert variant="destructive">
								Couldn't load everything this would send. Reload to try again.
							</Alert>
						)}
						{failure !== undefined && (
							<Alert variant="destructive">
								{failureMessage(failure)}
								{!isApiFailure(failure) &&
									" It may have been sent. Choose Send to check. It won't be sent twice."}
							</Alert>
						)}
					</Stack>
				</CardContent>
				<CardFooter className="justify-end gap-2">
					<Button
						variant="secondary"
						size="sm"
						disabled={chats.isPending}
						// Another tab may have sent it.
						onClick={() => decide(readStored(answerKey) ?? "rejected")}
					>
						Reject
					</Button>
					<Button size="sm" disabled={!ready || chats.isPending} onClick={() => send(project)}>
						{chats.isPending ? "Sending…" : "Send"}
					</Button>
				</CardFooter>
			</Card>
		</section>
	);
}

/** The member's project with this id, or the only one with this name. */
function findProject(projects: readonly Project[], wanted: string): Project | undefined {
	const mine = projects.filter((project) => project.isMember);
	const named = mine.filter(({ name }) => name.toLowerCase() === wanted.toLowerCase());
	return mine.find(({ id }) => id === wanted) ?? (named.length === 1 ? named[0] : undefined);
}

const focusOnMount = (element: HTMLElement | null) => element?.focus();

/** Where whoever manages the project gives a bot what the request needs; nothing for anyone else. */
function SettingsLink({ project, needs }: { project: Project; needs: ProjectResource }) {
	const { manageConnectors, manageComputer } = project.permissions.resources;
	const forConnector = needs.kind === "connector";
	if (forConnector ? !manageConnectors : !manageComputer) return null;
	return (
		<Link
			{...(forConnector ? projectConnectorsLink(project) : projectComputerLink(project))}
			className={buttonVariants({ variant: "outline", size: "sm", className: "self-start" })}
		>
			Open project settings
		</Link>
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
