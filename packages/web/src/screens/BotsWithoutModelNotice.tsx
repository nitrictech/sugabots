import { CircleAlert } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect } from "react";
import { refreshBots, useModels } from "@/lib/bots.ts";
import { botSettingsLink, settingsSectionLink } from "@/lib/links.ts";
import { listNames } from "@/lib/name-list.ts";
import type { ModelProblem } from "@/lib/owner-pages.ts";
import { useWorkspace, useWorkspacePermissions } from "@/lib/workspace.ts";
import { Alert, AlertDescription } from "@/ui/primitives/alert.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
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
	const workspaceId = useWorkspace().workspace?.id;
	// Turning models on or off can also move a bot to another one without an event, so each check fetches the bots too.
	useEffect(() => {
		if (dataUpdatedAt > 0) refreshBots(queries, workspaceId);
	}, [queries, workspaceId, dataUpdatedAt]);
	if (manageProviders && models?.length === 0) {
		return (
			<Alert role="note">
				<Row wrap gap={2} justify="between">
					<Text size="sm" className="min-w-0 flex-1 wrap-anywhere">
						{botNames(bots)} can’t reply without a model.
					</Text>
					<Link
						{...settingsSectionLink("providers")}
						className={buttonVariants({ size: "sm", className: "max-md:min-h-11" })}
					>
						Turn on a model
					</Link>
				</Row>
			</Alert>
		);
	}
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
						<Link {...settingsSectionLink("providers")}>
							Enable a model for projects and automations
						</Link>
						.
					</>
				) : (
					"Ask a workspace Admin to enable a model for projects and automations."
				)}
			</>
		);
	}
	return `Ask a workspace Admin to turn on a model for ${botNames(bots)}.`;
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
				<Link {...botSettingsLink(only.bot)}>
					{only.problem === "notChosen" ? "Choose a model" : "Choose another model"}
				</Link>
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
					<Link {...botSettingsLink(bot)} aria-label={`Choose a model for ${bot.name}`}>
						{bot.name}
					</Link>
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
