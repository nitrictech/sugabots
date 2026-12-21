import type { Bot } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { useModels } from "@/lib/bots.ts";
import { botSettingsLink, settingsSectionLink } from "@/lib/links.ts";
import { useWorkspacePermissions } from "@/lib/workspace.ts";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { WarningText } from "@/ui/primitives/warning-text.tsx";

/**
 * By Send, in the model's place, each bot the message must go to that has no
 * model, and so can't answer, with what would give it one.
 */
export function BotsWithoutModelNotice({ bots }: { bots: readonly Bot[] }) {
	return bots.map((bot) => (
		<WarningText key={bot.id} className="wrap-anywhere">
			{bot.name} has no model yet. <GivingItAModel bot={bot} />
		</WarningText>
	));
}

/**
 * What gives `bot` a model. A Personal Assistant starts with the workspace's
 * default, so when the workspace offers none, a provider needs to be set up.
 */
function GivingItAModel({ bot }: { bot: Bot }) {
	const manageProviders = useWorkspacePermissions().manageProviders;
	const { data: models } = useModels(bot.assistant);
	if (bot.assistant && models?.models.length === 0) {
		if (!manageProviders) return "A workspace administrator turns on a model for it.";
		return (
			<>
				<Link
					{...settingsSectionLink("providers")}
					className={buttonVariants({ variant: "link", size: "xs" })}
				>
					Turn on a model
				</Link>{" "}
				to send this.
			</>
		);
	}
	if (!bot.permissions.update) return "Somebody who can change this bot chooses its model.";
	return (
		<>
			<Link {...botSettingsLink(bot)} className={buttonVariants({ variant: "link", size: "xs" })}>
				Choose a model
			</Link>{" "}
			to send this.
		</>
	);
}
