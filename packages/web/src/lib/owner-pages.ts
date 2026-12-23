import { Folder, type IconComponent, Monitor, Sliders, Wrench, Zap } from "@nitric/suga-icons";
import type { Bot } from "@sugabots/contracts";
import { useModels } from "@/lib/bots.ts";
import {
	automationBotProblem,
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
 * one whose latest run failed.
 */
type OwnerProblems = Partial<Record<OwnerPageName, string>>;

/** The problem an owner's automations page sets right: one of them is failing. */
const AUTOMATION_FAILED = "An automation's last run failed";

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
		automations: automationFailed ? (automationBotProblem(owner) ?? AUTOMATION_FAILED) : undefined,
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
	enabledModels: readonly { modelId: string; directChatsOnly?: boolean }[] | undefined,
): string | undefined {
	if (!lead) return undefined;
	if (lead.model === null)
		return "bot" in owner ? "No model chosen" : `${lead.name} has no model chosen`;
	if (!enabledModels) return undefined;
	const chosen = enabledModels.find((model) => model.modelId === lead.model);
	if (!chosen) return "This model is unavailable to you";
	if (chosen.directChatsOnly && !("bot" in owner))
		return "Projects need a workspace key or a model that works without one";
	return undefined;
}
