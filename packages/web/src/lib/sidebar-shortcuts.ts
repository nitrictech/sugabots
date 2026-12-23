import type { WorkspacePin } from "@sugabots/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Effect } from "effect";
import { useState } from "react";
import { client } from "@/api.ts";
import { botsQuery, usePinBot } from "@/lib/bots.ts";
import { projectsQuery, usePinProject } from "@/lib/projects.ts";
import type { ResourceOwner } from "@/lib/resource-owner.tsx";
import { useWorkspace } from "@/lib/workspace.ts";

export type SidebarShortcuts = ReturnType<typeof useSidebarShortcuts>;

type PinMove = {
	workspace: string;
	pin: WorkspacePin;
	before: WorkspacePin | null;
};

/** Older bot responses can mark a pin without a position. Keep their relative order. */
export function comparePinPositions(a: { pinPosition?: number }, b: { pinPosition?: number }) {
	return (a.pinPosition ?? Number.MAX_SAFE_INTEGER) - (b.pinPosition ?? Number.MAX_SAFE_INTEGER);
}

export function workspacePin(owner: ResourceOwner): WorkspacePin {
	return "project" in owner
		? { kind: "project", id: owner.project.id }
		: { kind: "bot", id: owner.bot.id };
}

export function shortcutKey(owner: ResourceOwner) {
	const pin = workspacePin(owner);
	return `${pin.kind}:${pin.id}`;
}

function isPinned(owner: ResourceOwner) {
	return "project" in owner ? owner.project.pinPosition !== undefined : owner.bot.pinned;
}

/** Pin and reorder projects and bots together in the workspace list. */
export function useSidebarShortcuts() {
	const project = usePinProject();
	const bot = usePinBot();

	const workspace = useWorkspace().workspace?.id;
	const queries = useQueryClient();
	const [pendingOrder, setPendingOrder] = useState<{
		workspace: string;
		positions: Map<string, number>;
	}>();
	const move = useMutation({
		mutationFn: ({ workspace, pin, before }: PinMove) =>
			Effect.runPromise(
				client.api.workspaces.movePin({ params: { workspace }, payload: { pin, before } }),
			),
		onSettled: (_data, _error, { workspace }) =>
			Promise.all([
				queries.invalidateQueries({ queryKey: projectsQuery(workspace).queryKey }),
				queries.invalidateQueries({ queryKey: botsQuery(workspace).queryKey }),
			]),
	});

	function pinnedItems(items: ResourceOwner[]) {
		const pins = items.filter(isPinned);
		// Projects and bots refresh separately. Mixing old and new positions can move a row twice.
		if (pendingOrder && pendingOrder.workspace === workspace) {
			const { positions } = pendingOrder;
			const rank = (owner: ResourceOwner) => positions.get(shortcutKey(owner)) ?? positions.size;
			return pins.sort((a, b) => rank(a) - rank(b));
		}
		return pins.sort((a, b) =>
			comparePinPositions("project" in a ? a.project : a.bot, "project" in b ? b.project : b.bot),
		);
	}

	function movePin(order: readonly ResourceOwner[], movedIndex: number) {
		const moved = order[movedIndex];
		if (!workspace || !moved) return;
		const next = order[movedIndex + 1];
		project.reset();
		bot.reset();
		// Apply the order in the render that clears the drag preview. Mutation notifications arrive later.
		const positions = new Map(order.map((owner, index) => [shortcutKey(owner), index]));
		setPendingOrder({ workspace, positions });
		move.mutate(
			{ workspace, pin: workspacePin(moved), before: next ? workspacePin(next) : null },
			{ onSettled: () => setPendingOrder(undefined) },
		);
	}

	function togglePin(owner: ResourceOwner) {
		move.reset();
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
		pinnedItems,
		movePin,
		togglePin,
		saving: project.isPending || bot.isPending || pendingOrder !== undefined,
		error: move.error
			? "Couldn't save the new pin order. Try again."
			: project.error
				? "Couldn't update this project's pin. Try again."
				: bot.error
					? "Couldn't update this bot's pin. Try again."
					: undefined,
	};
}
