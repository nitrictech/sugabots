import { AnimatePresence, motion } from "motion/react";
import type { ReactNode } from "react";
import { useState } from "react";
import { cast } from "@/cast";
import { type ChatBot, ChatMention, ChatMessage, ChatText } from "@/components/chat";
import { DemoCard } from "@/components/demo-card";
import { riseIn } from "@/components/reveal";
import { ChoiceChips } from "@/components/ui/choice-chips";

interface Scenario {
	label: string;
	message: ReactNode;
	/** The bot that answers and what it says, or none when the lead bot reads it and leaves it to the members. */
	reply?: { bot: ChatBot; text: string };
	why: string;
}

const scenarios = {
	justWrite: {
		label: "Just write",
		message: "Can you find flights to Lisbon on Friday?",
		reply: { bot: cast.tripPlanner, text: "On it. Looking at Friday evening flights now." },
		why: "Nobody is mentioned, so Trip Planner answers: it's the project's lead bot.",
	},
	mentionBot: {
		label: "Mention a bot",
		message: (
			<>
				<ChatMention>@budget-keeper</ChatMention> how much is left in the holiday pot?
			</>
		),
		reply: { bot: cast.budgetKeeper, text: "€924, before flights." },
		why: "You mentioned Budget Keeper, so Budget Keeper answers. Mention two bots and both answer, at once.",
	},
	mentionOnlyMembers: {
		label: "Mention only members",
		message: (
			<>
				<ChatMention>@sam</ChatMention> are you free that weekend?
			</>
		),
		why: "A message that mentions only members is likely for them. Trip Planner reads it and answers only if it can help; otherwise it reacts 👀 to show it read it.",
	},
} satisfies Record<string, Scenario>;

type ScenarioName = keyof typeof scenarios;

const scenarioLabels = Object.fromEntries(
	Object.entries(scenarios).map(([name, scenario]) => [name, scenario.label]),
) as Record<ScenarioName, string>;

/** Pick a message to send in a project led by Trip Planner and see who answers it. */
export function WhoReplies() {
	const [picked, setPicked] = useState<ScenarioName>("justWrite");
	const scenario: Scenario = scenarios[picked];

	return (
		<DemoCard>
			<ChoiceChips
				label="In the Family project, led by Trip Planner:"
				labelClassName="float-left pr-1 text-sm font-medium"
				className="border-b border-landing-line px-5 py-3"
				options={scenarioLabels}
				value={picked}
				onChange={setPicked}
			/>
			<AnimatePresence mode="wait" initial={false}>
				<motion.div
					key={picked}
					initial="hidden"
					animate="visible"
					exit="hidden"
					variants={{ visible: { transition: { staggerChildren: 0.35 } } }}
					className="flex min-h-64 flex-col gap-5 px-4 py-5 sm:px-6"
				>
					<motion.div variants={riseIn} className="flex flex-col items-end gap-1">
						<ChatMessage author={cast.you} mine className="w-full">
							<ChatText>{scenario.message}</ChatText>
						</ChatMessage>
						{!scenario.reply && (
							<motion.span
								variants={riseIn}
								className="flex h-6 items-center gap-1.25 rounded-lg bg-landing-chip px-2 text-xs font-medium text-landing-secondary tabular-nums"
							>
								👀 1
							</motion.span>
						)}
					</motion.div>
					{scenario.reply && (
						<motion.div variants={riseIn}>
							<ChatMessage author={scenario.reply.bot} time="6:03">
								<ChatText>{scenario.reply.text}</ChatText>
							</ChatMessage>
						</motion.div>
					)}
					<motion.p
						variants={riseIn}
						className="mt-auto rounded-2xl bg-landing-chip px-4 py-3 text-sm text-pretty text-landing-secondary"
					>
						{scenario.why}
					</motion.p>
				</motion.div>
			</AnimatePresence>
		</DemoCard>
	);
}
