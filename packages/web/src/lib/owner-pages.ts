import type { Bot } from "@sugabots/contracts";
import { BookOpen, Folder, type LucideIcon, Monitor, Settings2, Wrench, Zap } from "lucide-react";
import { useModels } from "@/lib/bots.ts";
import {
	type OwnerPage,
	type ResourceOwner,
	resourcePermissions,
	useLeadBot,
} from "@/lib/resource-owner.tsx";

/** One of a bot's or a project's own pages, as its sidebar and a phone's page of it list them. */
interface OwnerPageEntry {
	to: Extract<OwnerPage, { page: OwnerPageName }> | { page: "skills"; bot: Bot };
	label: string;
	icon: LucideIcon;
}

/** A bot's and a project's own pages, each named by the segment of its address after the owner's. */
export const OWNER_PAGE_NAMES = [
	"files",
	"automations",
	"computer",
	"connectors",
	"skills",
	"settings",
] as const;

export type OwnerPageName = (typeof OWNER_PAGE_NAMES)[number];

/**
 * The owner's own pages the viewer may open, in the order they are listed:
 * its files and automations, then, for whoever may open its settings, its
 * computers while the workspace has them and the owner uses one, its
 * connectors and its settings. A project's bots all use its computer.
 */
export function ownerPages(
	owner: ResourceOwner,
	{ computersOn }: { computersOn: boolean },
): OwnerPageEntry[] {
	const usesComputer = computersOn && ("bot" in owner ? owner.bot.usesComputer : true);
	return [
		{ to: { page: "files" }, label: "Files", icon: Folder },
		{ to: { page: "automations" }, label: "Automations", icon: Zap },
		...(resourcePermissions(owner).openSettings
			? [
					...(usesComputer
						? [{ to: { page: "computer" } as const, label: "Computers", icon: Monitor }]
						: []),
					{ to: { page: "connectors" } as const, label: "Connectors", icon: Wrench },
				]
			: []),
		...("bot" in owner && owner.bot.permissions.talk
			? [{ to: { page: "skills", bot: owner.bot } as const, label: "Skills", icon: BookOpen }]
			: []),
		...(resourcePermissions(owner).openSettings
			? [{ to: { page: "settings" } as const, label: "Settings", icon: Settings2 }]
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
 * its lead bot (the bot itself, or a project's lead bot) and the workspace's
 * models switched on: no settings problem while either is loading.
 */
export function useOwnerProblems(owner: ResourceOwner, automationFailed: boolean): OwnerProblems {
	const lead = useLeadBot(owner);
	const enabledModels = useModels().data?.models;
	return {
		settings: settingsProblem(owner, lead, enabledModels),
		automations: automationFailed ? AUTOMATION_FAILED : undefined,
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
	enabledModels: readonly { modelId: string }[] | undefined,
): string | undefined {
	if (!lead) return undefined;
	if (lead.model === null)
		return "bot" in owner ? "No model chosen" : `${lead.name} has no model chosen`;
	if (enabledModels && !enabledModels.some((model) => model.modelId === lead.model)) {
		return "This model is no longer turned on for the workspace";
	}
	return undefined;
}
