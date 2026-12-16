import type {
	AnsweredApproval,
	ApprovalRequest,
	Project,
	WorkspaceApprovals,
} from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { Check, X } from "lucide-react";
import { useApprovalToolSource, useAskedIn } from "@/lib/approval-tool-source.ts";
import { closedApprovalMessage } from "@/lib/approvals.ts";
import { useReviewToolCall } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import { approvalsLink } from "@/lib/links.ts";
import { formatTimeAfterVerb } from "@/lib/list-time.ts";
import { SIDE_BY_SIDE, useMediaQuery } from "@/lib/media.ts";
import { toolTitle } from "@/lib/tool-names.ts";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { ChatLink } from "@/shell/ChatLink.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { buttonVariants } from "@/ui/primitives/button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";
import { PageBack } from "./page-back.tsx";
import { Answer, ApprovalDestination, ExactRequest } from "./ToolApprovalCard.tsx";
import { awaitsApproval } from "./tool-activity.ts";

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
	if (approvals.isPending) return null;
	const found = findRequest(approvals.data, callId);
	if (!found) {
		return (
			<EmptyState title="This request is no longer here">
				It may have been answered a while ago, or its chat removed.
			</EmptyState>
		);
	}
	return <ApprovalDetail key={callId} found={found} />;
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
	const back = <Link {...approvalsLink()} aria-label="Back to Approvals" className="self-start" />;

	return (
		<div className="tab-bar-clearance min-h-0 flex-1 overflow-y-auto">
			<article
				aria-label={`Approval request: ${toolTitle(call.tool)}`}
				className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-8 pt-8 pb-8 max-md:gap-5 max-md:px-4 max-md:pt-safe-or-3"
			>
				<PageBack label="Approvals" render={back} />
				<header className="flex items-start gap-3">
					<ConnectorMark
						markId={connector?.markId}
						name={toolSourceName}
						icon={hostRequest?.icon}
						size="sm"
					/>
					<Stack gap={1} className="min-w-0 wrap-anywhere">
						<Heading level={1}>{action}</Heading>
						<Text size="sm">
							{hostRequest?.description ?? `${bot.name} wants to use ${toolSourceName}`}
						</Text>
						<Text size="xs" tone="muted">
							Asked {askedIn}
						</Text>
					</Stack>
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
				<Row wrap justify="between" gap={3} className="max-md:flex-col max-md:items-stretch">
					{answer && answer.status !== "closed" ? (
						// Announced when the member has just answered it here.
						<AnswerGiven answer={answer} announced={review.isSuccess} />
					) : (
						<PendingApprovalAnswer request={request} actionLabel={action} review={review} />
					)}
					<RequestChatLink
						request={request}
						project={project}
						className={buttonVariants({ variant: "ghost", className: "max-md:self-center" })}
					/>
				</Row>
			</article>
		</div>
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
			<Text
				as="p"
				size="sm"
				tone="muted"
				role={review.error ? "status" : undefined}
				className="wrap-anywhere"
			>
				{closedApprovalMessage(call, bot.name)}
			</Text>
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
		<Text
			as="p"
			size="sm"
			tone="muted"
			role={announced ? "status" : undefined}
			className="flex items-center gap-1.5 wrap-anywhere"
		>
			{allowed ? (
				<Check aria-hidden size={13} strokeWidth={2.8} />
			) : (
				<X aria-hidden size={13} strokeWidth={2.8} />
			)}
			{allowed ? "Allowed" : "Denied"}
			{answer.decidedByName && ` by ${answer.decidedByName}`}
			{` ${formatTimeAfterVerb(new Date(answer.decidedAt), new Date())}`}
		</Text>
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
