import { Button } from "@/ui/primitives/button.tsx";
import { Row } from "@/ui/primitives/layout.tsx";
import { BotsWithoutModelNotice } from "./BotsWithoutModelNotice.tsx";
import { type ChatBots, type DraftFloor, draftReplies } from "./chat-recipients.ts";
import { ModelName } from "./ModelName.tsx";

type LoadingList = { pending: boolean; retry: () => void };

/** Both composers wait for the records needed to predict a reply before checking models. */
export function composerReplies(
	floor: DraftFloor,
	chatBots: ChatBots,
	unresolvedMembers?: LoadingList,
) {
	const replies = draftReplies(floor, chatBots);
	if (!replies) return waitForList("project bots", chatBots);
	if (unresolvedMembers) return waitForList("project members", unresolvedMembers);

	const { hint, repliers, model, withoutModel } = replies;
	const { models } = chatBots;
	if (replies.needsModelList && !models.data) {
		return waitForList("models", { pending: models.isPending, retry: () => void models.refetch() });
	}
	const first = repliers[0];
	return {
		repliers,
		model: model && <ModelName modelId={model} />,
		held: withoutModel.length > 0 && (
			<BotsWithoutModelNotice directChat={chatBots.directChat} bots={withoutModel} />
		),
		loading: undefined,
		hint:
			hint && first && repliers.length > 1 ? (
				<>
					<span className="sr-only md:not-sr-only">{hint}</span>
					<Row aria-hidden="true" gap={1} className="min-w-0 md:hidden">
						<span className="truncate">{first.name}</span>
						<span className="shrink-0">and {repliers.length - 1} more will reply.</span>
					</Row>
				</>
			) : (
				hint
			),
	};
}

export function waitForList(
	list: "project bots" | "project members" | "models" | "mentions",
	{ pending, retry }: LoadingList,
) {
	return {
		repliers: [],
		model: undefined,
		hint: undefined,
		loading: pending ? `Loading ${list}…` : undefined,
		held: !pending && (
			<Button
				type="button"
				size="xs"
				variant="link"
				// Keep the draft focused so the phone tabs don't move Retry before the tap lands.
				onMouseDown={(event) => event.preventDefault()}
				onClick={retry}
			>
				Retry loading {list}
			</Button>
		),
	};
}
