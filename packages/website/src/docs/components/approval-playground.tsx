import { PlugIcon } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useState } from "react";
import { cast } from "@/cast";
import {
	type ApprovalDecision,
	ChatApproval,
	ChatMessage,
	ChatText,
	ChatToolStep,
	ChatWorkedFor,
} from "@/components/chat";
import { DemoCard } from "@/components/demo-card";
import { riseIn } from "@/components/reveal";
import { ChoiceChips } from "@/components/ui/choice-chips";

/** A tool's access, as a connector's page names it. */
const toolAccesses = {
	allow: "Allowed",
	ask: "Ask first",
	off: "Off",
} as const;
type ToolAccess = keyof typeof toolAccesses;

const tools = {
	read: {
		label: "List issues",
		ran: "3 issues",
		fields: [["Team", "Ops"]],
		reply: "Three open issues for Ops. The oldest is the SSL renewal.",
	},
	change: {
		label: "Create issue",
		ran: "OPS-214",
		fields: [
			["Title", "Renew the SSL certificate"],
			["Team", "Ops"],
		],
		reply: "Filed it as OPS-214 for Ops.",
	},
} as const;
type ToolChoice = keyof typeof tools;

type Outcome = "refused" | "waits" | "runs";

function outcomeOf(access: ToolAccess): Outcome {
	if (access === "off") return "refused";
	return access === "allow" ? "runs" : "waits";
}

const outcomeText: Record<Exclude<Outcome, "waits">, string> = {
	refused: "The call is refused, and the bot is told the tool is off.",
	runs: "The tool is allowed, so it runs straight away.",
};

/** What happens to a call that waits, before and after it's answered. */
const answerText: Record<ApprovalDecision, string> = {
	pending: "The call waits in the chat until someone who's allowed to answer it does.",
	allowed: "You allowed the call, so it runs.",
	denied: "You denied the call, so it doesn't run. The bot is told, and carries on without it.",
};

const decisionOutcomes = {
	allowed: "Allowed by you",
	denied: `Denied by you. ${cast.inboxSorter.name} won't go ahead.`,
} as const;

const CHOICE_LEGEND = "pb-1.5 text-sm font-medium";

/** The approval rules to play with: set a tool's access, pick the tool, and answer the request. */
export function ApprovalPlayground() {
	const [access, setAccess] = useState<ToolAccess>("ask");
	const [tool, setTool] = useState<ToolChoice>("change");
	const [decision, setDecision] = useState<ApprovalDecision>("pending");
	const outcome = outcomeOf(access);
	const bot = cast.inboxSorter;
	const toolLabels = { read: tools.read.label, change: tools.change.label };
	const call = tools[tool];

	function reset<T>(apply: (value: T) => void) {
		return (value: T) => {
			apply(value);
			setDecision("pending");
		};
	}

	return (
		<DemoCard>
			<div className="flex flex-wrap gap-6 border-b border-landing-line px-5 py-4">
				<ChoiceChips
					label="The tool's access"
					labelClassName={CHOICE_LEGEND}
					options={toolAccesses}
					value={access}
					onChange={reset(setAccess)}
				/>
				<ChoiceChips
					label="The bot wants to"
					labelClassName={CHOICE_LEGEND}
					options={toolLabels}
					value={tool}
					onChange={reset(setTool)}
				/>
			</div>
			<AnimatePresence mode="wait" initial={false}>
				<motion.div
					key={`${access}-${tool}`}
					variants={riseIn}
					initial="hidden"
					animate="visible"
					exit="hidden"
					className="flex min-h-56 flex-col justify-center gap-5 px-5 py-5"
				>
					{outcome === "waits" && (
						<ChatMessage author={bot} time="9:41">
							<ChatApproval
								who={`${bot.name} wants to use Linear`}
								action={call.label}
								mark={<PlugIcon className="size-3.5" />}
								fields={call.fields}
								decision={decision}
								outcomes={decisionOutcomes}
								onDecide={setDecision}
							/>
						</ChatMessage>
					)}
					{outcome === "runs" && (
						<ChatMessage author={bot} time="9:41">
							<ChatWorkedFor seconds={2}>
								<ChatToolStep icon={PlugIcon} label={call.label} detail={call.ran} />
							</ChatWorkedFor>
							<ChatText>{call.reply}</ChatText>
						</ChatMessage>
					)}
					{outcome === "refused" && (
						<ChatMessage author={bot} time="9:41">
							<ChatWorkedFor seconds={1}>
								<ChatToolStep icon={PlugIcon} label={call.label} detail="Off" />
							</ChatWorkedFor>
							<ChatText>I can't {call.label.toLowerCase()} in Linear: that tool is off.</ChatText>
						</ChatMessage>
					)}
					<p className="text-pretty text-landing-secondary">
						{outcome === "waits" ? answerText[decision] : outcomeText[outcome]}
					</p>
				</motion.div>
			</AnimatePresence>
		</DemoCard>
	);
}
