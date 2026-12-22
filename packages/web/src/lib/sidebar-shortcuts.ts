import { usePinBot } from "@/lib/bots.ts";
import { usePinProject } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";

export type SidebarShortcuts = ReturnType<typeof useSidebarShortcuts>;

/** Older bot responses can mark a pin without a position. Keep their relative order. */
export function comparePinPositions(a: { pinPosition?: number }, b: { pinPosition?: number }) {
	return (a.pinPosition ?? Number.MAX_SAFE_INTEGER) - (b.pinPosition ?? Number.MAX_SAFE_INTEGER);
}

function isPinned(owner: ResourceOwner) {
	return "project" in owner ? owner.project.pinPosition !== undefined : owner.bot.pinned;
}

/** Pin projects and bots together in the workspace list. */
export function useSidebarShortcuts() {
	const project = usePinProject();
	const bot = usePinBot();

	function togglePin(owner: ResourceOwner) {
		if ("project" in owner) {
			bot.reset();
			project.mutate({ projectId: owner.project.id, pinned: !isPinned(owner) });
			return;
		}
		project.reset();
		bot.mutate({ botId: owner.bot.id, pinned: !owner.bot.pinned });
	}

	return {
		isPinned,
		togglePin,
		saving: project.isPending || bot.isPending,
		error: project.error
			? "Couldn't update this project's pin. Try again."
			: bot.error
				? "Couldn't update this bot's pin. Try again."
				: undefined,
	};
}
