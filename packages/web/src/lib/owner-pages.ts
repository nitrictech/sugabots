import { Folder, type IconComponent, Monitor, Sliders, Wrench, Zap } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { useModels } from "@/lib/bots.ts";
import {
	type OwnerPage,
	type ResourceOwner,
	resourcePermissions,
	useDefaultBot,
} from "@/lib/resource-owner.tsx";

/** One of a bot's or a project's own pages, as its sidebar and a phone's page of it list them. */
interface OwnerPageEntry {
	to: Extract<OwnerPage, { page: OwnerPageName }>;
	label: string;
	icon: IconComponent;
}

/** A bot's and a project's own pages, each named by the segment of its address after the owner's. */
export const OWNER_PAGE_NAMES = [
	"files",
	"automations",
	"computer",
	"connectors",
	"settings",
] as const;

export type OwnerPageName = (typeof OWNER_PAGE_NAMES)[number];

/**
 * The owner's own pages the viewer may open, in the order they are listed:
 * its files and automations, then, for whoever may open its settings, its
 * computers while the workspace has them and the owner uses one, its
 * connectors and its settings. Project Managers choose which bots may use the computer.
 */
export function ownerPages(
	owner: ResourceOwner,
	{ computersOn }: { computersOn: boolean },
): OwnerPageEntry[] {
	const usesComputer = computersOn && ("project" in owner || !!owner.bot.defaultProjectId);
	return [
		{ to: { page: "files" }, label: "Files", icon: Folder },
		{ to: { page: "automations" }, label: "Automations", icon: Zap },
		...(resourcePermissions(owner).openSettings
			? [
					...(usesComputer
						? [{ to: { page: "computer" } as const, label: "Computers", icon: Monitor }]
						: []),
					{ to: { page: "connectors" } as const, label: "Connectors", icon: Wrench },
					{ to: { page: "settings" } as const, label: "Settings", icon: Sliders },
				]
			: []),
	];
}

/**
 * What is wrong with an owner, by the page of its that sets it right: its
 * settings for no model or one since switched off, and its automations for
 * a missing bot or a failed run.
 */
type OwnerProblems = Partial<Record<OwnerPageName, string>>;

/**
 * What stops the owner working that its own pages set right, checked against
 * its default bot (the bot itself, or a project's default bot) and the workspace's
 * models switched on: no settings problem while either is loading.
 */
export function useOwnerProblems(owner: ResourceOwner, automationFailed: boolean): OwnerProblems {
	const lead = useDefaultBot(owner);
	const enabledModels = useModels().data?.models;
	return {
		settings: settingsProblem(owner, lead, enabledModels),
		automations: automationFailed ? "An automation needs attention" : undefined,
	};
}

/**
 * What an owner's alert in the sidebar says: every problem it has, its
 * settings' first, so a failing automation shows as a missing model does.
 */
export function problemsLabel(problems: OwnerProblems): string | undefined {
	const named = [problems.settings, problems.automations].filter(
		(problem) => problem !== undefined,
	);
	return named.length > 0 ? named.join(". ") : undefined;
}

function settingsProblem(
	owner: ResourceOwner,
	lead: Bot | undefined,
	enabledModels: readonly EnabledModel[] | undefined,
): string | undefined {
	if (!lead) return undefined;
	switch (modelProblem(owner, lead, enabledModels)) {
		case "notChosen":
			return "bot" in owner ? "No model chosen" : `${lead.name} has no model chosen`;
		case "unavailable":
			return "This model is unavailable to you";
		case "directChatsOnly":
			return "Projects need a workspace key or a model that works without one";
		case undefined:
			return undefined;
	}
}

type EnabledModel = { modelId: string; directChatsOnly?: boolean };

/** Why a bot can't answer the member: none chosen, one they can't use, or one that doesn't work in projects. */
export type ModelProblem = "notChosen" | "unavailable" | "directChatsOnly";

/**
 * Why the bot can't answer the member in the owner's chats. Until the
 * member's models load, or while the bot's model is hidden from the member,
 * only a missing selection can be reported.
 */
export function modelProblem(
	owner: ResourceOwner,
	bot: Bot,
	enabledModels: readonly EnabledModel[] | undefined,
): ModelProblem | undefined {
	if (bot.model === null) return "notChosen";
	if (!enabledModels || bot.model === undefined) return undefined;
	const chosen = enabledModels.find((model) => model.modelId === bot.model);
	if (!chosen) return "unavailable";
	return modelWorksIn(owner, chosen) ? undefined : "directChatsOnly";
}

/** Whether a model the member can use works in the owner's chats, as some only do in direct chats. */
export function modelWorksIn(
	owner: ResourceOwner,
	model: Pick<EnabledModel, "directChatsOnly">,
): boolean {
	return "bot" in owner || !model.directChatsOnly;
}
