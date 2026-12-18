import type { Bot, CurrentUser } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { RefreshCcw } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useOpenAutomationFeed } from "@/lib/chats.ts";
import { automationBesideChatLink } from "@/lib/links.ts";
import { usePanelKeys } from "@/lib/panel-keys.ts";
import { AutomationDirectory, useAutomationDirectory } from "@/shell/Automations.tsx";
import { Stage, StageBack, StageClose, type StageParent } from "@/shell/Stage.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { NewAutomationPage } from "./AutomationEditor.tsx";
import { ChatPane } from "./ChatPane.tsx";
import type { StagedChange } from "./staged.ts";

interface AutomationsStageProps {
	bot: Bot;
	signedIn: CurrentUser;
	view: AutomationsView;
	onViewChange: (view: AutomationsView) => void;
	/** Opens something else beside the bot's chat, such as a file from an automation's feed. */
	onStagedChange: StagedChange;
	onClose: () => void;
}

/** Which of a bot's automations are open beside its chat: all of them, one, or a new one being made. */
export type AutomationsView =
	| { kind: "list" }
	| { kind: "automation"; automationId: string }
	| { kind: "new" };

/**
 * A bot's automations, open large beside its chat as its computer is: all of
 * them, each opening its own feed in their place, or a new one being made.
 * An automation or a new one is a level inside the list, and the Back before its
 * name returns to the list, so the bot's chat stays in view throughout.
 * Escape goes back up a level at a time, as the Back does, then closes it.
 */
export function AutomationsStage({
	bot,
	signedIn,
	view,
	onViewChange,
	onStagedChange,
	onClose,
}: AutomationsStageProps) {
	const title = `${bot.name}'s automations`;
	const parent = { name: title, onBack: () => onViewChange({ kind: "list" }) };
	if (view.kind === "automation") {
		return (
			<AutomationFeed
				key={view.automationId}
				bot={bot}
				signedIn={signedIn}
				automationId={view.automationId}
				onStagedChange={onStagedChange}
				parent={parent}
				trailing={<StageClose onClose={onClose} />}
			/>
		);
	}
	const mark = <RefreshCcw aria-hidden size={16} />;
	if (view.kind === "new" && bot.permissions.resources.manageAutomations) {
		return (
			<Stage
				key="new"
				label="New automation"
				icon={mark}
				title="New automation"
				parent={parent}
				onClose={onClose}
			>
				<div className="-mx-6 min-h-0 flex-1 overflow-y-auto max-md:-mx-3">
					<NewAutomationPage
						owner={{ bot }}
						onCancel={() => onViewChange({ kind: "list" })}
						onCreated={(automation) =>
							onViewChange({ kind: "automation", automationId: automation.id })
						}
					/>
				</div>
			</Stage>
		);
	}
	return (
		<Stage key="list" label={title} icon={mark} title={title} onClose={onClose} bare>
			<div className="tab-bar-clearance min-h-0 flex-1 overflow-y-auto">
				<AutomationsBesideChat key={bot.defaultProjectId} bot={bot} onViewChange={onViewChange} />
			</div>
		</Stage>
	);
}

function AutomationsBesideChat({
	bot,
	onViewChange,
}: Pick<AutomationsStageProps, "bot" | "onViewChange">) {
	const directory = useAutomationDirectory({ bot }, (automationId) =>
		onViewChange({ kind: "automation", automationId }),
	);
	return (
		<AutomationDirectory
			{...directory}
			besideChat={{
				onNew: () => onViewChange({ kind: "new" }),
				render: (automationId) => <Link {...automationBesideChatLink(automationId)} />,
			}}
		/>
	);
}

/**
 * An automation's feed, where its runs post, opened first when it has none,
 * with its settings in its Details, Back to `parent` before its name, and
 * `trailing` at the right of its header.
 */
function AutomationFeed({
	bot,
	signedIn,
	automationId,
	onStagedChange,
	parent,
	trailing,
}: {
	bot: Bot;
	signedIn: CurrentUser;
	automationId: string;
	onStagedChange: StagedChange;
	/** The bot's automations, which the Back before the automation's name returns to. */
	parent: StageParent;
	trailing: ReactNode;
}) {
	const opened = useOpenAutomationFeed(bot.defaultProjectId, automationId);
	const keys = usePanelKeys<HTMLElement>(parent.onBack);
	const [detailsOpen, setDetailsOpen] = useState(false);
	return (
		// In place of the list, and like it, covering the chat on a phone; there
		// while its feed opens, so it holds the focus from the start.
		<Surface
			as="section"
			aria-label="Automation"
			{...keys}
			className="flex min-h-0 min-w-0 flex-1 max-md:absolute max-md:inset-0 max-md:z-40"
		>
			{opened.data ? (
				<ChatPane
					chatLocation={{ bot }}
					chatId={opened.data.id}
					signedIn={signedIn}
					place={{ kind: "own", detailsOpen, onDetailsChange: setDetailsOpen, parent, trailing }}
					onStagedChange={onStagedChange}
				/>
			) : (
				<div className="flex min-w-0 flex-1 flex-col">
					<header className="flex items-center justify-between px-4 py-3 max-md:pt-safe-or-3">
						<StageBack parent={parent} />
						{trailing}
					</header>
					{opened.isError ? (
						<EmptyState title="Couldn't open this automation">
							It may have been removed. Reload the page to try again.
						</EmptyState>
					) : (
						<Text role="status" align="center" tone="muted" size="sm">
							Loading automation…
						</Text>
					)}
				</div>
			)}
		</Surface>
	);
}
