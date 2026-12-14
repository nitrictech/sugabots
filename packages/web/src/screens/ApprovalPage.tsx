import type {
	AnsweredApproval,
	ApprovalRequest,
	AskedQuestion,
	Project,
	WorkspaceApprovals,
} from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { Check, X } from "lucide-react";
import { useState } from "react";
import { useApprovalToolSource, useAskedIn } from "@/lib/approval-tool-source.ts";
import { closedApprovalMessage } from "@/lib/approvals.ts";
import { useReviewToolCall } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import { useMarkedConnectors } from "@/lib/connectors.ts";
import { formatListTime } from "@/lib/list-time.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { splitToolKey, toolTitle } from "@/lib/tool-names.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { ChatLink } from "@/shell/ChatLink.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { type AnswerOutcome, ConnectorQuestionCard } from "./ConnectorQuestionCard.tsx";
import { PageBack } from "./page-back.tsx";
import { Answer, ApprovalDestination, ExactRequest } from "./ToolApprovalCard.tsx";
import { awaitsAnswer, awaitsApproval } from "./tool-activity.ts";

/** A request as the member's approvals list it: waiting on their decision, or answered. */
type ListedRequest =
	| { kind: "waiting"; request: ApprovalRequest }
	| { kind: "answered"; request: AnsweredApproval };

/**
 * One approval in full, on its own page: who wants to do what, every
 * input of the request as JSON, and Allow and Deny, or how it was
 * answered, with a way to the chat it was asked in.
 */
export function ApprovalPage({ callId }: { callId: string }) {
	const approvals = useWorkspaceApprovals();
	// A question answered here leaves the list, so the page remembers which, and how.
	const [answeredHere, setAnsweredHere] = useState<{ callId: string; outcome: AnswerOutcome }>();
	if (approvals.isPending) return null;
	const found = findRequest(approvals.data, callId);
	const waitingQuestion =
		found?.kind === "waiting" && found.request.question && awaitsAnswer(found.request.call)
			? { request: found.request, question: found.request.question }
			: undefined;
	// Answered here, the question leaves the list, though an approval its call
	// had before it may still be listed as answered.
	if (!waitingQuestion && answeredHere?.callId === callId) {
		// Announced, as the button that sent it is gone.
		return (
			<div role="status" className="contents">
				<AnswerOutcomeState outcome={answeredHere.outcome} />
			</div>
		);
	}
	if (!found) {
		return (
			<EmptyState title="This request is no longer here">
				It may have been answered a while ago, or its chat removed.
			</EmptyState>
		);
	}
	return (
		<div className="tab-bar-clearance min-h-0 flex-1 overflow-y-auto">
			{waitingQuestion ? (
				<WaitingQuestion
					key={waitingQuestion.question.id}
					{...waitingQuestion}
					onAnswering={(outcome) => setAnsweredHere(outcome && { callId, outcome })}
				/>
			) : (
				<ApprovalDetail key={callId} found={found} />
			)}
		</div>
	);
}

/** A connector's question waiting on the member, on its own page, with the way back to Approvals. */
function WaitingQuestion({
	request,
	question,
	onAnswering,
}: {
	request: ApprovalRequest;
	question: AskedQuestion;
	onAnswering: (outcome: AnswerOutcome | undefined) => void;
}) {
	return (
		<div className="mx-auto flex w-full max-w-md flex-col gap-4 px-4 pt-8 pb-8">
			<PageBack
				label="Approvals"
				render={
					<Link
						from="/$workspace"
						to="./approvals"
						aria-label="Back to Approvals"
						className="self-start"
					/>
				}
			/>
			<ListedQuestionCard request={request} question={question} onAnswering={onAnswering} />
		</div>
	);
}

/** How the question answered on this page went, once it has left the list. */
function AnswerOutcomeState({ outcome }: { outcome: AnswerOutcome }) {
	switch (outcome) {
		case "sent":
			return (
				<EmptyState title="Answer sent">
					The bot carries on with your answer in its chat.
				</EmptyState>
			);
		case "declined":
			return (
				<EmptyState title="Question declined">The bot carries on without your answer.</EmptyState>
			);
		case "closed":
			return (
				<EmptyState title="Question closed">
					It closed before your answer reached it, so the bot carries on without it.
				</EmptyState>
			);
	}
}

/**
 * A connector's question as the member's approvals list it, away from its
 * chat: the card, with which bot was answering, where and when it was asked,
 * and the way to its chat.
 */
export function ListedQuestionCard({
	request,
	question,
	onAnswering,
}: {
	request: ApprovalRequest;
	question: AskedQuestion;
	onAnswering?: (outcome: AnswerOutcome | undefined) => void;
}) {
	// Dated from when the server asked, not when its call began.
	const { project, askedIn } = useAskedIn({
		...request,
		call: { ...request.call, startedAt: question.askedAt },
	});
	const connector = useMarkedConnectors(
		[request.bot.id],
		request.projectId,
	)(request.bot.id).get(splitToolKey(request.call.tool).handle);
	return (
		<ConnectorQuestionCard
			call={request.call}
			question={question}
			chatId={request.chatId}
			connector={connector}
			onAnswering={onAnswering}
			context={
				<>
					Asked while {request.bot.name} was answering you {askedIn}.{" "}
					<RequestChatLink
						request={request}
						project={project}
						className="focus-ring rounded-sm underline"
					/>
				</>
			}
		/>
	);
}

function findRequest(
	approvals: WorkspaceApprovals | undefined,
	callId: string,
): ListedRequest | undefined {
	const waiting = approvals?.waiting.find((candidate) => candidate.call.id === callId);
	if (waiting) return { kind: "waiting", request: waiting };
	const answered = approvals?.answered.find((candidate) => candidate.call.id === callId);
	return answered && { kind: "answered", request: answered };
}

function ApprovalDetail({ found }: { found: ListedRequest }) {
	const { request } = found;
	const { call, bot } = request;
	const { connector, toolSourceName, action, hostRequest } = useApprovalToolSource(
		request,
		found.kind === "waiting" && awaitsApproval(call),
	);
	const review = useReviewToolCall(request.chatId, call.approval?.id);
	const answer = found.kind === "answered" ? found.request.answer : undefined;
	const { project, askedIn } = useAskedIn(request);
	const back = (
		<Link
			from="/$workspace"
			to="./approvals"
			aria-label="Back to Approvals"
			className="self-start"
		/>
	);

	return (
		<article
			aria-label={`Approval request: ${toolTitle(call.tool)}`}
			className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-8 pt-8 pb-8 max-md:gap-5 max-md:px-4 max-md:pt-safe-or-3"
		>
			<PageBack label="Approvals" render={back} />
			<header className="flex flex-col gap-3">
				<div className="flex items-center gap-3">
					<span aria-hidden className="flex shrink-0">
						<ConnectorMark
							markId={connector?.markId}
							name={toolSourceName}
							icon={hostRequest?.icon}
							size="sm"
						/>
					</span>
					{/* On a phone, the title first, then one line of who asked, for what, where and when. */}
					<div className="flex min-w-0 flex-col max-md:flex-col-reverse max-md:gap-1">
						<span className="truncate text-muted-foreground text-xs max-md:whitespace-normal max-md:text-sm">
							{hostRequest?.description ?? `${bot.name} wants to use ${toolSourceName}`}
							<span className="ms-3 md:hidden">{askedIn}</span>
						</span>
						<h1 className="m-0 truncate font-semibold text-xl text-foreground leading-tight tracking-tight max-md:whitespace-normal">
							{action}
						</h1>
					</div>
				</div>
				<p className="m-0 text-muted-foreground text-xs max-md:hidden">Asked {askedIn}</p>
			</header>
			<ApprovalDestination
				botName={bot.name}
				browserUrl={call.approval?.browserUrl}
				gitHub={call.approval?.gitHub}
				briefDestination={call.approval?.briefDestination}
				routineChange={call.approval?.routineChange}
				routineTimeZone={call.approval?.routineTimeZone}
				connectorUrl={connector?.url}
				connectorChanged={connector?.changed}
				waiting={call.approval?.status === "pending"}
			/>
			<ExactRequest input={call.input} />
			<div className="flex flex-wrap items-center gap-3 pt-1 max-md:flex-col max-md:items-stretch max-md:gap-4">
				{answer && answer.status !== "closed" ? (
					// Announced when the member has just answered it here.
					<AnswerGiven answer={answer} announced={review.isSuccess} />
				) : (
					<PendingApprovalAnswer request={request} actionLabel={action} review={review} />
				)}
				<span className="flex-1 max-md:hidden" />
				<RequestChatLink
					request={request}
					project={project}
					className="focus-ring rounded-sm font-medium text-xs text-primary max-md:self-center max-md:py-2 max-md:text-sm"
				/>
			</div>
		</article>
	);
}

/**
 * Allow and Deny for a request still waiting on the member, or why it closed.
 * A phone answers with two wide buttons.
 */
export function PendingApprovalAnswer({
	request,
	actionLabel,
	review,
}: {
	request: ApprovalRequest;
	/** What would be allowed, for Allow's accessible name. */
	actionLabel: string;
	review: ReturnType<typeof useReviewToolCall>;
}) {
	const phone = !useMediaQuery(SIDE_BY_SIDE);
	const { call, bot } = request;
	if (!awaitsApproval(call)) {
		return (
			<p role={review.error ? "status" : undefined} className="m-0 text-xs text-muted-foreground">
				{closedApprovalMessage(call, bot.name)}
			</p>
		);
	}
	return (
		<Answer
			pending={review.isPending || review.isSuccess}
			error={review.error}
			onDecide={(decision) => review.mutate({ call, decision })}
			actionLabel={actionLabel}
			pinned={phone}
		/>
	);
}

/** How a request was answered, by whom, and when; `announced` makes it a live region. */
function AnswerGiven({
	answer,
	announced,
}: {
	answer: Exclude<AnsweredApproval["answer"], { status: "closed" }>;
	announced: boolean;
}) {
	const allowed = answer.status === "allowed";
	return (
		<p
			role={announced ? "status" : undefined}
			className="m-0 flex items-center gap-1.5 text-xs text-muted-foreground"
		>
			{allowed ? (
				<Check aria-hidden size={13} strokeWidth={2.8} />
			) : (
				<X aria-hidden size={13} strokeWidth={2.8} />
			)}
			{allowed ? "Allowed" : "Denied"}
			{answer.decidedByName && ` by ${answer.decidedByName}`}
			{` at ${formatListTime(new Date(answer.decidedAt), new Date())}`}
		</p>
	);
}

/**
 * Open chat: the chat a request was asked in. A project's chat links once
 * `project` is known; a request outside any chat has none.
 */
export function RequestChatLink({
	request,
	project,
	className,
}: {
	request: ApprovalRequest;
	/** The project it was asked in, as `useAskedIn` finds it. */
	project: Project | undefined;
	className: string;
}) {
	if (!request.chatId || !request.rootChatId || (request.projectId !== null && !project))
		return null;
	return (
		<ChatLink project={project ?? null} chatId={request.chatId} className={className}>
			Open chat
		</ChatLink>
	);
}
