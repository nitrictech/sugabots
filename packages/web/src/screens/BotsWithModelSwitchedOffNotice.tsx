import type { Bot } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { X } from "lucide-react";
import { useState } from "react";
import { botSettingsLink } from "@/lib/links.ts";
import { buttonStyles } from "@/ui/button.tsx";
import { IconButton } from "@/ui/icon-button.tsx";
import { WarningText } from "@/ui/warning-text.tsx";
import { ComposerStrip } from "./ChatComposer.tsx";

/**
 * Over the draft, as strips like those for expired connector sign-ins, each
 * bot the message must go to whose model the workspace no longer offers, so
 * its reply would fail. Whoever may change the bot chooses another from here;
 * anyone else is told who can. The message still sends, so nothing is held.
 * Closing one hides it until the chat is next opened.
 */
export function BotsWithModelSwitchedOffNotice({ bots }: { bots: readonly Bot[] }) {
	return bots.map((bot) => <ModelSwitchedOffStrip key={bot.id} bot={bot} />);
}

function ModelSwitchedOffStrip({ bot }: { bot: Bot }) {
	const [dismissed, setDismissed] = useState(false);
	if (dismissed) return null;
	return (
		<ComposerStrip className="pr-1.5">
			<WarningText className="flex-1">
				<span className="max-md:hidden">
					{bot.name}'s model is turned off, so it can't reply.
					{!bot.permissions.update && " Somebody who can change this bot chooses its model."}
				</span>
				{/* A phone's row has room for one line beside the button, so it only says what happened. */}
				<span className="md:hidden">{bot.name}'s model is turned off.</span>
			</WarningText>
			<ChooseAnotherModel bot={bot} />
			<IconButton label="Dismiss" side="top" onClick={() => setDismissed(true)}>
				<X aria-hidden />
			</IconButton>
		</ComposerStrip>
	);
}

/**
 * Choose another model, in `bot`'s settings, for a member who may change the
 * bot: how a bot whose model was switched off is set right. Nothing for
 * anyone else.
 */
export function ChooseAnotherModel({ bot }: { bot: Bot }) {
	if (!bot.permissions.update) return null;
	return (
		<Link
			{...botSettingsLink(bot)}
			aria-label={`Choose another model for ${bot.name}`}
			className={buttonStyles({ variant: "secondary", size: "sm" })}
		>
			<span className="max-md:hidden">Choose another model</span>
			<span className="md:hidden">Choose</span>
		</Link>
	);
}
