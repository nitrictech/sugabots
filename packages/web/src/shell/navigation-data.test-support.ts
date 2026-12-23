import {
	type ApprovalRequest,
	type Bot,
	botParticipantOf,
	type ListedWrittenFile,
	messageAuthorName,
	movePinBefore,
	type Project,
	type ProjectColor,
	workspacePinSchema,
} from "@sugabots/contracts";
import { listedChat } from "@sugabots/contracts/testing";
import type { WorkspaceSearchResults } from "@sugabots/contracts/workspace-search";
import { Schema } from "effect";
import { HttpResponse, http, ws } from "msw";
import {
	appHandlers,
	storyChatDetails,
	storyChatFor,
	storyMessage,
	storyProjectChatDetails,
	storyProjectChatFor,
	storyWorkspace,
} from "@/story-app.test-support.tsx";
import {
	chief,
	growthDesk,
	linearHandler,
	oncall,
	revenue,
} from "./story-fixtures.test-support.ts";

const piper = {
	...growthDesk,
	name: "Piper",
	handle: "piper",
	address: "piper",
	color: "lime" as const,
	shape: "ghost" as const,
};
const scout = {
	...linearHandler,
	name: "Scout",
	handle: "scout",
	address: "scout",
	color: "purple" as const,
	shape: "pentagon" as const,
};
const bots = [
	{ ...chief, name: "Assistant", handle: "assistant", address: "assistant" },
	piper,
	scout,
	oncall,
];

function project(id: number, name: string, color: ProjectColor = "green"): Project {
	return {
		...revenue,
		id: `0199a3a0-0000-7000-8000-0000000003${String(id).padStart(2, "0")}`,
		name,
		slug: name.toLowerCase().replaceAll(" ", "-"),
		color,
		visibility: id === 1 ? "public" : "private",
		leadBotId: piper.id,
		botCount: 2,
	};
}

const cloud = project(1, "Sugabots Cloud", "plum");
const developer = project(2, "10x Developer");
const reviewer = project(4, "Code Reviewer");
export const docs = project(6, "Docs Reviewer");
const engineering = project(7, "Engineering", "orange");
const sentry = project(15, "Sentry Triage");
const projects = [
	cloud,
	developer,
	project(3, "Backlog Manager"),
	reviewer,
	project(5, "Code Reviewer 2"),
	docs,
	engineering,
	project(8, "Growth"),
	project(9, "Growth Hacker"),
	project(10, "Issue Triage"),
	project(11, "Millennial"),
	project(12, "Nitric Framework", "purple"),
	project(13, "Nitric Maintainer"),
	project(14, "Scrum Master"),
	sentry,
	project(16, "Sugabots Cloud Lead"),
	project(17, "Sugabots Complaint Department", "blue"),
	project(18, "Sugabots Traction"),
	project(19, "Support"),
];
export const recentProjects = [docs, engineering, sentry, cloud, reviewer];

type Place = Project | Bot;
const places = [...projects, ...bots];

function chat(place: Place, title: string, excerpt: string, bot: Bot = piper, id?: string) {
	const record = "slug" in place ? storyProjectChatFor(place) : storyChatFor(place);
	return { place, title, excerpt, bot, record: { ...record, id: id ?? record.id, title } };
}
type Chat = ReturnType<typeof chat>;
export const currentChat = chat(
	docs,
	"Bot collaboration guide",
	"I added a two-bot example and clarified who can read the replies.",
);
const quickstart = chat(
	docs,
	"Check the new quickstart",
	"All three commands worked on a clean install.",
	scout,
	"0199a3a0-0000-7000-8000-00000000ca06",
);
const release = chat(
	engineering,
	"Release checklist",
	"The release notes are ready for review.",
	scout,
);
const rollout = chat(cloud, "Production rollout", "All three regions are up to date.");
const permissions = chat(
	reviewer,
	"Review project permissions",
	"I found a missing check for project membership.",
	scout,
);
const unread = [quickstart, rollout, permissions];
const namedChats = [
	currentChat,
	quickstart,
	chat(
		docs,
		"December release notes",
		"This draft covers project roles and direct chats.",
		piper,
		"0199a3a0-0000-7000-8000-00000000cb06",
	),
	chat(
		docs,
		"API reference links",
		"Two links still point to the old site.",
		scout,
		"0199a3a0-0000-7000-8000-00000000cc06",
	),
	...(
		[
			["Update the install guide", "I fixed the Windows example and checked the download link."],
			["Connector permissions", "The guide now lists which GitHub permissions to grant."],
			["Getting started with files", "I added instructions for sharing a file in a project."],
			["Review the FAQ", "Two answers still mention the old settings page."],
			["Automation examples", "The weekly review and a manual run are ready to try."],
			["New member walkthrough", "I walked through the invitation as a new project member."],
		] as const
	).map(([title, excerpt], index) =>
		chat(docs, title, excerpt, piper, `0199a3a0-0000-7000-8000-00000000cd0${index}`),
	),
	release,
	rollout,
	permissions,
];
export const chats = [
	...namedChats,
	...places
		.filter((place) => !namedChats.some((c) => c.place === place))
		.map((place) =>
			chat(
				place,
				"Weekly recap",
				"The highlights from this week are ready.",
				"slug" in place ? piper : place,
			),
		),
];

const failures = [
	{ place: sentry, name: "Error report", error: "The Sentry connector needs to be reconnected." },
	{
		place: developer,
		name: "Daily code review",
		error: "The GitHub connector needs to be reconnected.",
	},
];

function approval(item: Chat, id: string, tool: string, title: string): ApprovalRequest {
	return {
		bot: botParticipantOf(item.bot),
		chatId: item.record.id,
		rootChatId: item.record.id,
		projectId: item.record.projectId,
		call: {
			type: "tool_call",
			id: `0199a3a0-0000-7000-8000-0000000007${id}`,
			tool,
			input: { repository: "nitrictech/sugabots", title },
			output: null,
			status: "awaiting_approval",
			error: null,
			atOffset: 0,
			startedAt: "2026-12-18T00:42:00.000Z",
			finishedAt: null,
			approval: {
				id: `approval-${id}`,
				status: "pending",
				approvers: "chat",
				decidedByName: null,
				decidedAt: null,
			},
		},
	};
}
const requests = [
	{
		chat: currentChat,

		request: approval(
			currentChat,
			"01",
			"github__create_pull_request",
			"Clarify how bots work together in a project",
		),
	},
	{
		chat: release,

		request: approval(release, "02", "github__create_issue", "Check the December release"),
	},
];

function messagesFor(item: Chat) {
	const message = (id: string, by: Bot | "you", text: string, minute: string) =>
		storyMessage({ id, by, text, chatId: item.record.id, at: `2026-12-18T00:${minute}:00.000Z` });
	if (item !== currentChat) return [message("01", item.bot, item.excerpt, "19")];
	return [
		message(
			"01",
			"you",
			"Could you check the collaboration guide? It’s hard to tell what happens when one bot asks another for help.",
			"32",
		),
		message(
			"02",
			piper,
			"The guide explains how to mention a bot, but the example stops at the first reply. I’d show what both bots do in the same chat.",
			"34",
		),
		message(
			"03",
			"you",
			"Try it with a real example from the quickstart. Can Scout check the install steps?",
			"36",
		),
		message(
			"04",
			scout,
			"I ran the three commands on a clean install. They all worked. I’d explain that the second command creates the project before asking readers to run it.",
			"39",
		),
		message(
			"05",
			piper,
			item.excerpt +
				"\n\n**How bots work together**\n\nAsk Piper to review the quickstart. Piper can ask Scout to check a command. Scout replies here, so everyone in the project can see the result without opening a second chat.",
			"42",
		),
	];
}

const plan: ListedWrittenFile = {
	id: "0199a3a0-0000-7000-8000-0000000000f1",
	chatId: currentChat.record.id,
	kind: "markdown",
	title: "Bot collaboration guide",
	version: 1,
	createdBy: { botId: piper.id, name: piper.name },
	createdAt: "2026-12-18T00:42:00.000Z",
	updatedAt: "2026-12-18T00:42:00.000Z",
};
const files = [
	{ project: docs, file: plan, body: currentChat.excerpt },
	{
		project: engineering,
		file: {
			...plan,
			id: "0199a3a0-0000-7000-8000-0000000000f2",
			chatId: release.record.id,
			title: "December release plan",
			createdBy: { botId: scout.id, name: scout.name },
		},
		body: "Review the release notes, verify the install guide and publish the updated packages.",
	},
];
const automations = [
	{ place: docs, name: "Daily Docs Accuracy Review" },
	{ place: engineering, name: "Weekly release report" },
	...failures,
].map(({ place, name }, i) => ({
	projectId: place.id,
	name,
	id: `0199a3a0-0000-7000-8000-0000000003b${i}`,
}));

/** The real Search dialog reads all four result groups from one workspace request. */
function searchWorkspace(query: string): WorkspaceSearchResults {
	const terms = query.toLowerCase().trim().split(/\s+/);
	const matches = (...values: string[]) => {
		const text = values.join(" ").toLowerCase();
		return terms.every((term) => text.includes(term));
	};
	return {
		chats: chats
			.filter((item) =>
				matches(
					item.title,
					item.place.name,
					...messagesFor(item).map(({ author }) => messageAuthorName(author)),
				),
			)
			.map(({ record: { id, projectId, title, resolvedAt } }) => ({
				id,
				projectId,
				title,
				resolvedAt,
			})),
		messages: chats.flatMap((item) => {
			const [first, ...rest] = messagesFor(item)
				.filter((message) => matches(message.content))
				.map((message) => ({
					id: message.id,
					author: messageAuthorName(message.author),
					at: message.createdAt,
					excerpt: message.content,
				}));
			if (!first) return [];
			return [
				{
					kind: "chat" as const,
					projectId: item.record.projectId,
					chatId: item.record.id,
					chatTitle: item.title,
					matches: [first, ...rest] as const,
					matchCount: 1 + rest.length,
					moreMatches: false,
				},
			];
		}),
		automations: automations.filter((item) => matches(item.name)),
		files: files
			.filter(({ project, file, body }) =>
				matches(`${file.title}.md`, project.name, body, "Files Markdown"),
			)
			.map(({ project, file }) => ({
				id: file.id,
				name: file.title,
				projectId: project.id,
				kind: file.kind,
			})),
	};
}

/** Use the app's routes, search, and permissions with a busy workspace. */
export function navigationHandlers() {
	const api = import.meta.env.VITE_API_URL as string;
	const itemFor = (id: unknown) => chats.find((item) => item.record.id === id);
	let nextPosition = 0;
	const listedProjects: Project[] = projects.map((project) =>
		project === docs || project === engineering
			? { ...project, pinPosition: nextPosition++ }
			: project,
	);
	const listedBots: Bot[] = bots.map((bot) => ({
		...bot,
		assistant: false,
		pinned: bot === piper,
		...(bot === piper && { pinPosition: nextPosition++ }),
	}));
	function pinBot(id: unknown, pinned: boolean) {
		const index = listedBots.findIndex((item) => item.id === id);
		const bot = listedBots[index];
		if (!bot) return new HttpResponse(null, { status: 404 });
		const { pinPosition, ...rest } = bot;
		listedBots[index] = {
			...rest,
			pinned,
			...(pinned && { pinPosition: pinPosition ?? nextPosition++ }),
		};
		return HttpResponse.json(listedBots[index]);
	}
	return [
		http.post(`${api}/workspaces/:workspace/pins/move`, async ({ request }) => {
			const { pin, before } = Schema.decodeUnknownSync(
				Schema.Struct({
					pin: workspacePinSchema,
					before: Schema.NullOr(workspacePinSchema),
				}),
			)(await request.json());
			const pins = [
				...listedProjects.map((item, index) => ({
					kind: "project" as const,
					id: item.id,
					item,
					index,
				})),
				...listedBots.map((item, index) => ({ kind: "bot" as const, id: item.id, item, index })),
			]
				.filter(({ item }) => item.pinPosition !== undefined)
				.sort((a, b) => (a.item.pinPosition ?? 0) - (b.item.pinPosition ?? 0));
			movePinBefore(pins, pin, before, (item) => item);
			pins.forEach((entry, pinPosition) => {
				if (entry.kind === "project") listedProjects[entry.index] = { ...entry.item, pinPosition };
				else listedBots[entry.index] = { ...entry.item, pinPosition };
			});
			nextPosition = pins.length;
			return new HttpResponse(null, { status: 204 });
		}),
		http.put(`${api}/projects/:projectId/pin`, async ({ params, request }) => {
			const index = listedProjects.findIndex((item) => item.id === params.projectId);
			const project = projects[index];
			if (!project) return new HttpResponse(null, { status: 404 });
			const { pinned } = (await request.json()) as { pinned: boolean };
			listedProjects[index] = pinned
				? {
						...project,
						pinPosition: listedProjects[index]?.pinPosition ?? nextPosition++,
					}
				: project;
			return new HttpResponse(null, { status: 204 });
		}),
		http.put(`${api}/bots/:botId/pin`, ({ params }) => pinBot(params.botId, true)),
		http.delete(`${api}/bots/:botId/pin`, ({ params }) => pinBot(params.botId, false)),
		http.get(`${api}/workspaces/:workspace/chats/attention-marks`, () =>
			HttpResponse.json({
				projects: Object.fromEntries(
					projects.map((project) => [
						project.id,
						{
							unreadMessages: unread.filter((item) => item.place === project).length,
							needsApproval: false,
							failedAutomations: failures.filter((item) => item.place === project).length,
						},
					]),
				),
			}),
		),
		http.post(`${api}/workspaces/:workspace/search`, async ({ request }) => {
			const { query } = (await request.json()) as { query: string };
			return HttpResponse.json(searchWorkspace(query));
		}),
		http.get(`${api}/workspaces/:workspace/computer-providers/access`, () =>
			HttpResponse.json({ enabled: true }),
		),
		http.get(`${api}/projects/:projectId/chats`, ({ params }) =>
			HttpResponse.json({
				chats: chats
					.filter((c) => c.record.projectId === params.projectId)
					.map((item) => {
						const messages = messagesFor(item);
						const authors = messages
							.map((message) => message.author)
							.filter((author) => author.kind !== "automation_trigger");
						return listedChat(item.record, {
							participants: [...new Map(authors.map((author) => [author.id, author])).values()],
							messageCount: messages.length,
							lastMessageAt: messages.at(-1)?.createdAt ?? null,
							unreadMessages: unread.includes(item) ? 1 : 0,
							needsApproval: requests.some((r) => r.chat === item),
						});
					}),
				automations: [],
				runs: [],
			}),
		),
		http.get(`${api}/chats/:chatId/messages`, ({ params }) => {
			const item = itemFor(params.chatId);
			return HttpResponse.json({
				items: item ? messagesFor(item).map((message) => ({ kind: "message", message })) : [],
				nextCursor: null,
			});
		}),
		http.get(`${api}/chats/:chatId`, ({ params }) => {
			const item = itemFor(params.chatId);
			if (!item) return new HttpResponse(null, { status: 404 });
			const messages = messagesFor(item);
			const details =
				"slug" in item.place
					? {
							...storyProjectChatDetails(item.place, bots, messages),
							projectBots: [piper, scout].map(botParticipantOf),
						}
					: storyChatDetails(item.place, messages);
			return HttpResponse.json({
				...details,
				chat: {
					...details.chat,
					title: item.title,
					id: item.record.id,
					rootChatId: item.record.id,
				},
			});
		}),
		http.get(`${api}/projects/:projectId/bots`, () => HttpResponse.json([piper, scout])),
		http.get(`${api}/workspaces/:workspace/chats/approvals`, () =>
			HttpResponse.json({ waiting: requests.map((item) => item.request), answered: [] }),
		),
		http.get(`${api}/workspaces/:workspace/chats/attention`, () =>
			HttpResponse.json({ waitingApprovals: requests.length, unreadForYou: 0 }),
		),
		http.get(`${api}/projects/:projectId/files`, ({ params }) =>
			HttpResponse.json(
				files.filter(({ project }) => project.id === params.projectId).map(({ file }) => file),
			),
		),
		ws
			.link(`${api.replace(/^http/, "ws")}/files/:fileId/live`)
			.addEventListener("connection", ({ client }) => client.close()),
		...files.flatMap(({ file, body }) => {
			const version = { number: 1, author: file.createdBy, createdAt: file.createdAt };
			return [
				http.get(`${api}/files/${file.id}`, () =>
					HttpResponse.json({
						...file,
						content: `# ${file.title}\n\n${body}`,
						shownVersion: version,
					}),
				),
				http.get(`${api}/files/${file.id}/versions`, () => HttpResponse.json([version])),
			];
		}),
		http.get(`${api}/projects/:projectId/automations`, ({ params }) => {
			const failure = failures.find((f) => f.place.id === params.projectId);
			const automation = automations.find((item) => item.projectId === params.projectId);
			if (!automation) return HttpResponse.json([]);
			return HttpResponse.json([
				{
					...automation,
					workspaceId: storyWorkspace.id,
					instructions: failure
						? "Check for new problems and report changes."
						: params.projectId === docs.id
							? "Check the quickstart and the API reference."
							: "Summarize this week’s release notes.",
					triggers: [],
					state: "enabled",
					createdById: null,
					pausedAfterFailures: false,
					createdAt: plan.createdAt,
					updatedAt: plan.updatedAt,
					status: {
						failing: !!failure,
						latestRun: failure
							? {
									id: "0199a3a0-0000-7000-8000-0000000003c3",
									state: "failed",
									posted: false,
									acceptedAt: plan.updatedAt,
									error: failure.error,
								}
							: null,
					},
				},
			]);
		}),
		...appHandlers({ projects: listedProjects, bots: listedBots }),
	];
}
