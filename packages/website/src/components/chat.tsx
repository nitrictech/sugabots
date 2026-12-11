import type { AvatarParts } from "@sugabots/avatars";
import { cn } from "cn";
import { CheckIcon, ChevronRightIcon, type LucideIcon, XIcon } from "lucide-react";
import { AnimatePresence } from "motion/react";
import { type ComponentProps, type ReactNode, useRef } from "react";
import { BotAvatar } from "@/components/bot-avatar";
import { RevealItem } from "@/components/reveal";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";

/*
 * A chat drawn the way the app draws one: a member's words in a bubble, with
 * their face and name at its head in a colour of their own, the viewer's own
 * on the right in indigo, and a bot's words open on the page under its face,
 * name and time, after what it did on the way.
 */

export interface ChatBot {
	kind: "bot";
	name: string;
	avatar: AvatarParts;
}

interface ChatMember {
	kind: "member";
	name: string;
	initials: string;
	/** A licensed photo, which the demos show in place of the initials. */
	photo?: string;
}

/** Who wrote a message: a bot with its face, or a member. */
export type ChatAuthor = ChatBot | ChatMember;

/** A bot's face, or a member's photo or initials. Sized by `className`, at the app's 16px by default in a message. */
export function ChatAvatar({ author, className }: { author: ChatAuthor; className?: string }) {
	if (author.kind === "bot") return <BotAvatar {...author.avatar} className={className} />;
	return (
		<Avatar className={className}>
			{author.photo && <AvatarImage src={author.photo} alt="" />}
			<AvatarFallback className="bg-landing-control text-3xs font-semibold text-landing-secondary">
				{author.initials}
			</AvatarFallback>
		</Avatar>
	);
}

/** The colours the app sets members' names in, so a group chat tells them apart; dark theme's. */
const NAME_COLOURS = [
	"text-landing-name-1",
	"text-landing-name-2",
	"text-landing-name-3",
	"text-landing-name-4",
	"text-landing-name-5",
	"text-landing-name-6",
	"text-landing-name-7",
	"text-landing-name-8",
	"text-landing-name-9",
	"text-landing-name-10",
] as const;

/** A member's name colour, the same every time for the same name. */
function nameColour(name: string): string {
	let hash = 0;
	for (const character of name) hash = (hash * 31 + character.charCodeAt(0)) >>> 0;
	return NAME_COLOURS[hash % NAME_COLOURS.length] ?? NAME_COLOURS[0];
}

/** How big a face is at a message's head, as the app draws it. */
const FACE = "size-4";

interface ChatMessageProps {
	author: ChatAuthor;
	/** The viewer's own message, drawn on the right in indigo without a head. */
	mine?: boolean;
	/** When it was sent, at a bot's head: "6:03". */
	time?: string;
	className?: string;
	/** Its words, then anything under them: for a bot, what it did first, like `ChatWorkedFor`. */
	children: ReactNode;
}

/** One message, as the app draws a bot's, a member's, or the viewer's own. */
export function ChatMessage({ author, mine = false, time, className, children }: ChatMessageProps) {
	if (author.kind === "bot") {
		return (
			<article className={cn("flex flex-col", className)}>
				<header className="flex items-center gap-2 pb-2 text-xs text-landing-faint">
					<span aria-hidden className="flex">
						<ChatAvatar author={author} className={FACE} />
					</span>
					<span className="font-medium text-landing-muted">{author.name}</span>
					{time && <span className="tabular-nums">{time}</span>}
				</header>
				<div className="flex min-w-0 flex-col items-start gap-1.5">{children}</div>
			</article>
		);
	}
	if (mine) {
		return (
			<article className={cn("flex justify-end", className)}>
				<div className="max-w-4/5 min-w-0 rounded-3xl bg-landing-own px-3.5 py-2 text-landing-text-strong">
					{/* Seen, the message's place on the right says whose it is; heard, its author's name does. */}
					<header className="sr-only">{author.name}</header>
					{children}
				</div>
			</article>
		);
	}
	return (
		<article className={cn("flex", className)}>
			<div className="max-w-4/5 min-w-0 rounded-3xl bg-landing-chip px-3.5 py-2">
				<header className="flex items-center gap-1.5 pb-0.5 text-xs">
					<span aria-hidden className="flex">
						<ChatAvatar author={author} className={FACE} />
					</span>
					<span className={cn("font-medium", nameColour(author.name))}>{author.name}</span>
				</header>
				{children}
			</div>
		</article>
	);
}

/** A message's words. */
export function ChatText({ className, ...props }: ComponentProps<"p">) {
	return (
		<p
			className={cn("self-stretch text-sm leading-relaxed text-pretty break-words", className)}
			{...props}
		/>
	);
}

/** A mention in a message's words, as the app sets one: `@sam` on a chip. */
export function ChatMention({ children }: { children: ReactNode }) {
	return (
		<span className="rounded-md bg-landing-mention px-1 py-px font-medium text-landing-text">
			{children}
		</span>
	);
}

/** A handle at the start of a word, as a mention is written: `@budget-keeper`. */
const MENTION = /(@[a-z0-9-]+)/;

/** Words with each mention in them on its chip, as the app sets them. */
export function withMentions(words: ReactNode): ReactNode {
	if (typeof words !== "string") return words;
	let offset = 0;
	return words.split(MENTION).map((piece) => {
		// Keyed by where it starts in the words, which no other piece shares.
		const key = offset;
		offset += piece.length;
		return MENTION.test(piece) ? <ChatMention key={key}>{piece}</ChatMention> : piece;
	});
}

/** Over a bot's words, the line that opens what it did on the way: "Worked for 4s". */
export function ChatWorkedFor({ seconds, children }: { seconds: number; children?: ReactNode }) {
	return (
		<div className="mb-1.5 flex flex-col gap-1.5 self-stretch border-b border-landing-line pb-2.5">
			<p className="flex items-center gap-1 text-sm text-landing-muted">
				Worked for {seconds}s
				<ChevronRightIcon
					aria-hidden
					className={cn("size-3.5 transition-transform", children && "rotate-90")}
				/>
			</p>
			{children}
		</div>
	);
}

/** One thing a bot did, under its Worked for line: the tool's icon, what it did, and what came of it. */
export function ChatToolStep({
	icon: Icon,
	label,
	detail,
}: {
	/** The icon the app shows for the tool's family. */
	icon: LucideIcon | ((props: { className?: string }) => ReactNode);
	label: string;
	/** What came of it, quieter: "2 results". */
	detail?: string;
}) {
	return (
		<p className="flex min-w-0 items-center gap-2 text-sm text-landing-muted">
			<Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.75} />
			<span className="min-w-0 truncate">{label}</span>
			{detail && <span className="shrink-0 text-landing-faint tabular-nums">{detail}</span>}
		</p>
	);
}

export type ApprovalDecision = "pending" | "allowed" | "denied";

interface ChatApprovalProps {
	/** Who wants what, over the action: "Ticket Desk wants to use Stripe". */
	who: string;
	/** What would happen: "Create refund". */
	action: string;
	/** The app's mark, beside who wants to use it. */
	mark: ReactNode;
	/** What the call would be made with, as the card lists it: Amount, $1,280. */
	fields?: readonly (readonly [label: string, value: string])[];
	decision: ApprovalDecision;
	/** What became of it once answered either way: "Allowed by you". */
	outcomes: Record<Exclude<ApprovalDecision, "pending">, string>;
	onDecide: (decision: Exclude<ApprovalDecision, "pending">) => void;
}

/** A tool call a bot wants to make, held under its words for someone to allow or deny, as the app's card shows it. */
export function ChatApproval({
	who,
	action,
	mark,
	fields = [],
	decision,
	outcomes,
	onDecide,
}: ChatApprovalProps) {
	const card = useRef<HTMLElement>(null);

	// Answering removes the buttons, so focus moves to the card rather than being lost.
	function decide(answer: Exclude<ApprovalDecision, "pending">) {
		onDecide(answer);
		card.current?.focus();
	}

	return (
		<section
			ref={card}
			tabIndex={-1}
			aria-label={`Approval request: ${action}`}
			className="flex w-full max-w-md flex-col gap-2.5 rounded-3xl bg-landing-raised pt-2.5 pr-3 pb-3 pl-2.5 ring-1 ring-landing-line outline-none focus-visible:ring-2 focus-visible:ring-landing-accent"
		>
			<div className="flex items-start gap-2.5">
				<span className="mt-px flex size-6 shrink-0 items-center justify-center rounded-md bg-landing-control text-xs font-semibold text-landing-text">
					{mark}
				</span>
				<span className="flex min-w-0 flex-col gap-0.5">
					<span className="text-xs leading-snug text-landing-muted">{who}</span>
					<span className="text-sm leading-snug font-medium wrap-anywhere">{action}</span>
				</span>
			</div>
			{fields.length > 0 && (
				<dl className="ml-8 grid grid-cols-capped-label gap-x-4 gap-y-0.5 text-sm">
					{fields.map(([label, value]) => (
						<div key={label} className="contents">
							<dt className="text-landing-muted">{label}</dt>
							<dd className="min-w-0 wrap-anywhere">{value}</dd>
						</div>
					))}
				</dl>
			)}
			<div className="ml-8">
				<AnimatePresence mode="wait" initial={false}>
					<RevealItem key={decision} initial="hidden" animate="visible" exit="hidden">
						{decision === "pending" ? (
							<div className="flex gap-2">
								<button
									type="button"
									onClick={() => decide("allowed")}
									className="h-7 rounded-lg bg-landing-pill px-3 text-xs font-semibold text-landing-page transition-colors hover:bg-landing-pill-hover"
								>
									Allow
								</button>
								<button
									type="button"
									onClick={() => decide("denied")}
									className="h-7 rounded-lg bg-landing-button px-3 text-xs font-semibold text-landing-text transition-colors hover:bg-landing-control"
								>
									Deny
								</button>
							</div>
						) : (
							<p
								aria-hidden
								className="flex items-start gap-1.5 text-xs leading-normal text-landing-muted"
							>
								{decision === "allowed" ? (
									<CheckIcon aria-hidden className="mt-0.5 size-3 shrink-0" strokeWidth={2.8} />
								) : (
									<XIcon aria-hidden className="mt-0.5 size-3 shrink-0" strokeWidth={2.8} />
								)}
								{outcomes[decision]}
							</p>
						)}
					</RevealItem>
				</AnimatePresence>
				{/* There before the answer, so screen readers read the outcome out when it's filled in. */}
				<p role="status" className="sr-only">
					{decision === "pending" ? "" : outcomes[decision]}
				</p>
			</div>
		</section>
	);
}
