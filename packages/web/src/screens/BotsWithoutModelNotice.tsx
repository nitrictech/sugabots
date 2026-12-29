import { CircleAlert } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type MouseEvent, type ReactNode, useEffect } from "react";
import { useModels } from "@/lib/bots.ts";
import { botSettingsLink, settingsSectionLink } from "@/lib/links.ts";
import { listNames } from "@/lib/name-list.ts";
import type { ModelProblem } from "@/lib/owner-pages.ts";
import { useWorkspacePermissions } from "@/lib/workspace.ts";
import { Alert, AlertDescription } from "@/ui/primitives/alert.tsx";
import { Stack } from "@/ui/primitives/layout.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** A bot the message must go to that can't answer in this chat, and why. */
export interface BotWithoutModel {
	bot: Bot;
	problem: ModelProblem;
}

/**
 * Why the message can't be sent to `bots` in this chat, and what gives
 * them a model that works here: a link for a member who may do it, otherwise
 * whom to ask. Bots with the same way forward share one line.
 */
export function BotsWithoutModelNotice({
	directChat,
	bots,
}: {
	/** Whether this is a direct chat, where a member's own subscription works too. */
	directChat: boolean;
	bots: readonly BotWithoutModel[];
}) {
	const { manageProviders } = useWorkspacePermissions();
	// No event says when a model becomes available again, so check while this holds the message.
	const { data, dataUpdatedAt } = useModels({ refetchInterval: 30_000 });
	const models = data?.models;
	const queries = useQueryClient();
	// Turning models on or off can also move a bot to another one without an event, so each check fetches the bots too.
	useEffect(() => {
		if (dataUpdatedAt === 0) return;
		void queries.invalidateQueries({ queryKey: ["bots"] });
		void queries.invalidateQueries({ queryKey: ["project-bots"] });
	}, [queries, dataUpdatedAt]);
	return (
		// The composer announces what holds a message back, so this isn't an alert of its own.
		<Alert variant="destructive" role="note">
			<CircleAlert />
			<AlertDescription className="wrap-anywhere">
				<Text as="div" size="xs">
					{!models ? (
						describeProblem(bots)
					) : models.some((model) => directChat || !model.directChatsOnly) ? (
						<ChoosingModels bots={bots} />
					) : (
						<TurningOnAModel
							bots={bots}
							onlyDirectChatModels={models.length > 0}
							manageProviders={manageProviders}
						/>
					)}
				</Text>
			</AlertDescription>
		</Alert>
	);
}

/** While no model works in this chat there is none to choose, so an Admin turns one on first. */
function TurningOnAModel({
	bots,
	onlyDirectChatModels,
	manageProviders,
}: {
	bots: readonly BotWithoutModel[];
	/** Whether the member has models that work only in their direct chats. */
	onlyDirectChatModels: boolean;
	manageProviders: boolean;
}) {
	if (onlyDirectChatModels) {
		return (
			<>
				{describeProblem(bots)}{" "}
				{manageProviders ? (
					<>
						<ProvidersLink>Enable a model for projects and automations</ProvidersLink>.
					</>
				) : (
					"Ask a workspace Admin to enable a model for projects and automations."
				)}
			</>
		);
	}
	if (!manageProviders) return `Ask a workspace Admin to turn on a model for ${botNames(bots)}.`;
	return (
		<>
			<ProvidersLink>Turn on a model</ProvidersLink> so {botNames(bots)} can reply.
		</>
	);
}

/** Who chooses each bot's model: the member where they may, otherwise whoever manages that bot. */
function ChoosingModels({ bots }: { bots: readonly BotWithoutModel[] }) {
	const editable = bots.filter(({ bot }) => bot.permissions.update);
	const others = bots.filter(({ bot }) => !bot.permissions.update);
	const shared = others.filter(({ bot }) => bot.visibility === "public");
	const restricted = others.filter(({ bot }) => bot.visibility !== "public");
	return (
		<Stack gap={1}>
			{editable.length > 0 && <ChooseModels bots={editable} />}
			{shared.length > 0 && <AskToChoose who="a Bot Manager" bots={shared} />}
			{restricted.length > 0 && (
				<AskToChoose who="the creator or a workspace Admin" bots={restricted} />
			)}
		</Stack>
	);
}

/** One bot's link names the action. Several bots share the action and each links to its own settings. */
function ChooseModels({ bots }: { bots: readonly BotWithoutModel[] }) {
	const [only] = bots;
	if (only && bots.length === 1) {
		return (
			<div>
				{describeProblem(bots)}{" "}
				<BotSettingsLink bot={only.bot}>
					{only.problem === "notChosen" ? "Choose a model" : "Choose another model"}
				</BotSettingsLink>
				.
			</div>
		);
	}
	return (
		<div>
			Choose models that work in projects for{" "}
			{bots.map(({ bot }, index) => (
				<Fragment key={bot.id}>
					{index > 0 && (index === bots.length - 1 ? " and " : ", ")}
					<BotSettingsLink bot={bot} label={`Choose a model for ${bot.name}`}>
						{bot.name}
					</BotSettingsLink>
				</Fragment>
			))}
			.
		</div>
	);
}

function AskToChoose({ who, bots }: { who: string; bots: readonly BotWithoutModel[] }) {
	const [only] = bots;
	const choice =
		bots.length > 1 ? "one for each" : only?.problem === "notChosen" ? "one" : "another";
	return (
		<div>
			{describeProblem(bots)} Ask {who} to choose {choice}.
		</div>
	);
}

/** Only a project's message can go to several bots, whose problems may differ. */
function describeProblem(bots: readonly BotWithoutModel[]): string {
	const [only] = bots;
	if (!only || bots.length > 1) return `${botNames(bots)} need models that work in projects.`;
	const { name } = only.bot;
	switch (only.problem) {
		case "notChosen":
			return `${name} has no model yet.`;
		case "unavailable":
			return `${name}'s model is unavailable.`;
		case "directChatsOnly":
			return `${name}'s model only works in direct chats.`;
	}
}

/** Every bot by name, as the member may need to take one off the message. */
function botNames(bots: readonly BotWithoutModel[]): string {
	return listNames(
		bots.map(({ bot }) => bot.name),
		{ maxNamed: Number.POSITIVE_INFINITY },
	);
}

function ProvidersLink({ children }: { children: ReactNode }) {
	return (
		<Link {...settingsSectionLink("providers")} onMouseDown={keepDraftFocus}>
			{children}
		</Link>
	);
}

function BotSettingsLink({
	bot,
	label,
	children,
}: {
	bot: Bot;
	/** Names the link where its text alone doesn't say what it does. */
	label?: string;
	children: ReactNode;
}) {
	return (
		<Link {...botSettingsLink(bot)} aria-label={label} onMouseDown={keepDraftFocus}>
			{children}
		</Link>
	);
}

/** Blurring the draft on press brings a phone's tabs back and moves the link before the tap lands. */
function keepDraftFocus(event: MouseEvent) {
	event.preventDefault();
}
