import type { AnsweredApproval, ApprovalRequest } from "@sugabots/contracts";
import { Link, linkOptions } from "@tanstack/react-router";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { useState } from "react";
import {
	hostRequestPresentation,
	useApprovalToolSource,
	useAskedIn,
} from "@/lib/approval-tool-source.ts";
import { closedApprovalMessage } from "@/lib/approvals.ts";
import { useReviewToolCall } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import { stepLabel } from "@/lib/tool-names.ts";
import {
	ListedQuestionCard,
	PendingApprovalAnswer,
	RequestChatLink,
} from "@/screens/ApprovalPage.tsx";
import type { AnswerOutcome } from "@/screens/ConnectorQuestionCard.tsx";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { ApprovalDestination, FoldedRequest } from "@/screens/ToolApprovalCard.tsx";
import { awaitsAnswer, awaitsApproval } from "@/screens/tool-activity.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { ListTime, Page } from "@/shell/Page.tsx";
import { Alert, AlertDescription, AlertTitle } from "@/ui/primitives/alert.tsx";
import { SectionLabel } from "@/ui/primitives/section-label.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";

/** How many answered requests show before Show older. */
const ANSWERED_SHOWN = 10;

/**
 * Approvals: every request waiting on the member across the workspace, a
 * connector's question to them included, each answered where it stands,
 * then the latest answered, each of which opens in
 * full.
 */
export function Approvals() {
	const approvals = useWorkspaceApprovals();
	const waiting = approvals.data?.waiting ?? [];
	const answered = approvals.data?.answered ?? [];
	const [showAll, setShowAll] = useState(false);
	// A question answered here after it closed leaves the list like an answered
	// one, so the list says which closed first.
	const [closedHere, setClosedHere] = useState<ApprovalRequest[]>([]);
	const answeredFrom = (request: ApprovalRequest) => (outcome: AnswerOutcome | undefined) =>
		setClosedHere((closed) => [
			...closed.filter((earlier) => earlier.call.id !== request.call.id),
			...(outcome === "closed" ? [request] : []),
		]);
	const answeredShown = showAll ? answered : answered.slice(0, ANSWERED_SHOWN);

	return (
		<Page title="Approvals" place={{ kind: "tab" }}>
			<div className="flex flex-col gap-3 px-6 pt-6 pb-12 max-md:px-4 max-md:pt-1.5">
				{approvals.isError && (
					<p className="m-0 px-1 text-muted-foreground">Approvals couldn't be loaded.</p>
				)}
				{approvals.isSuccess && (
					<>
						{closedHere.map((request) => (
							<Alert key={request.call.id}>
								<AlertTitle>Question closed</AlertTitle>
								<AlertDescription>
									The question {request.bot.name} was waiting on closed before your answer reached
									it.
								</AlertDescription>
							</Alert>
						))}
						{waiting.length === 0 ? (
							<NothingWaiting />
						) : (
							<>
								<SectionHeading>Waiting on you</SectionHeading>
								<ul className="m-0 flex list-none flex-col gap-2 p-0 pb-5">
									{waiting.map((request) => {
										const { call, question } = request;
										return (
											<li key={question?.id ?? call.id}>
												{awaitsAnswer(call) && question ? (
													<ListedQuestionCard
														request={request}
														question={question}
														onAnswering={answeredFrom(request)}
													/>
												) : (
													<WaitingCard request={request} />
												)}
											</li>
										);
									})}
								</ul>
							</>
						)}
						{answered.length > 0 && (
							<>
								<SectionHeading>Resolved</SectionHeading>
								<ul className="m-0 flex list-none flex-col p-0">
									{answeredShown.map((request) => (
										<li key={request.call.id}>
											<ResolvedRow request={request} />
										</li>
									))}
								</ul>
								{answered.length > answeredShown.length && (
									<button
										type="button"
										onClick={() => setShowAll(true)}
										// As Open chat is on a request's page, centred and sized for a thumb on a phone.
										className="focus-ring self-start rounded-sm px-1 font-medium text-xs text-primary max-md:self-center max-md:py-2 max-md:text-sm"
									>
										Show {answered.length - answeredShown.length} more
									</button>
								)}
							</>
						)}
					</>
				)}
			</div>
		</Page>
	);
}

/** In place of the waiting requests while there are none: a card saying so, and what would come here. */
function NothingWaiting() {
	return (
		// On a phone, as tall as the card at the top of the next tab's Settings, so moving between them is still.
		<div className="mb-5 flex items-center gap-3.5 rounded-xl border border-border bg-card p-4 max-md:mb-3 max-md:min-h-24 max-md:rounded-2xl max-md:py-0">
			<span
				aria-hidden
				className="grid size-10 shrink-0 place-items-center rounded-lg bg-secondary text-muted-foreground"
			>
				<ShieldCheck size={20} strokeWidth={1.75} />
			</span>
			<div className="flex min-w-0 flex-col gap-0.5">
				<p className="m-0 font-medium text-sm text-foreground">Nothing waiting on you</p>
				<p className="m-0 text-xs text-muted-foreground max-md:text-sm">
					Bots ask here before they do anything you need to allow, and connectors ask what only you
					can answer.
				</p>
			</div>
		</div>
	);
}

/**
 * A section's quiet heading. On a phone it is set as Settings' group headings
 * are, the next tab's, at the same size and inset and as far from what it
 * heads (with the list's 12px gap, 10px), so moving between them is still.
 */
function SectionHeading({ children }: { children: string }) {
	return (
		<SectionLabel
			headingLevel={2}
			className="px-1 max-md:-mb-0.5 max-md:px-0.5 max-md:leading-normal"
		>
			{children}
		</SectionLabel>
	);
}

/** A request's own page, with every field of it. */
function approvalLink(request: ApprovalRequest) {
	return linkOptions({
		from: "/$workspace",
		to: "./approvals/$call",
		params: { call: request.call.id },
	});
}

/**
 * A request waiting on the member, as a card: what the bot would do, which
 * bot, in which project and when, the request itself, and Allow and Deny, with a
 * way to the chat it was asked in.
 */
function WaitingCard({ request }: { request: ApprovalRequest }) {
	const { bot, call } = request;
	const { action, hostRequest, connector, toolSourceName } = useApprovalToolSource(
		request,
		awaitsApproval(call),
	);
	const { project, askedIn: asked } = useAskedIn(request);
	const review = useReviewToolCall(request.chatId, call.approval?.id);
	return (
		<article
			aria-label={`${bot.name}: ${action}`}
			className="flex flex-col gap-3 rounded-xl border border-border p-4 max-md:rounded-2xl max-md:bg-card max-md:p-3.5"
		>
			<Link
				{...approvalLink(request)}
				className="focus-ring -m-1 flex items-start gap-3 rounded-lg p-1 max-md:items-center"
			>
				{hostRequest ? (
					<ConnectorMark name={action} icon={hostRequest.icon} size="md" />
				) : connector ? (
					<ConnectorMark name={toolSourceName} markId={connector.markId} size="md" />
				) : (
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />
				)}
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<h3 className="m-0 font-semibold text-sm text-foreground max-md:font-medium max-md:text-base">
						{action}
					</h3>
					<span className="text-muted-foreground text-xs">
						{hostRequest ? (
							<SpacedText parts={[hostRequest.description, asked]} />
						) : (
							`${bot.name} asked ${asked}`
						)}
					</span>
				</div>
				<ChevronRight
					aria-hidden
					size={16}
					strokeWidth={2}
					className="shrink-0 text-muted-foreground md:hidden"
				/>
			</Link>
			<div className="ml-9 min-w-0 max-md:ml-0">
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
				<FoldedRequest input={call.input} />
			</div>
			<div className="ml-9 flex flex-wrap items-center gap-3 max-md:ml-0 max-md:flex-col max-md:items-stretch">
				<PendingApprovalAnswer request={request} actionLabel={action} review={review} />
				<span className="flex-1 max-md:hidden" />
				<RequestChatLink
					request={request}
					project={project}
					// A phone reaches the chat from the request's own page.
					className="focus-ring rounded-sm text-xs text-muted-foreground hover:text-foreground max-md:hidden"
				/>
			</div>
		</article>
	);
}

/** A resolved request: who asked, what it would have done, and how it ended. */
function ResolvedRow({ request }: { request: AnsweredApproval }) {
	const { bot, answer, call } = request;
	const action = stepLabel(call.tool);
	const hostRequest = hostRequestPresentation(call.tool, bot.name);
	return (
		<Link
			{...approvalLink(request)}
			className="focus-ring flex items-center gap-3 rounded-lg px-3 py-2.5 text-xs transition-colors hover:bg-muted/50 max-md:min-h-14 max-md:px-1 max-md:text-sm max-md:active:bg-accent"
		>
			{hostRequest ? (
				<ConnectorMark name={action} icon={hostRequest.icon} size="md" />
			) : (
				<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={20} />
			)}
			{/* On a phone, what it would have done over which bot, as two lines. */}
			<div className="min-w-0 flex-1">
				<div className="truncate text-muted-foreground max-md:flex max-md:flex-col max-md:gap-0.5">
					<span className="text-foreground max-md:order-2 max-md:truncate max-md:text-xs max-md:text-muted-foreground">
						{hostRequest?.description ?? bot.name}
					</span>{" "}
					<span className="max-md:truncate max-md:text-foreground">{action}</span>
				</div>
				{answer.status === "closed" && (
					<p className="mt-1 mb-0 text-muted-foreground text-xs wrap-anywhere">
						{closedApprovalMessage(call, bot.name)}
					</p>
				)}
			</div>
			{answer.status !== "closed" && (
				<span className="shrink-0 text-muted-foreground text-xs">
					{answer.status === "allowed" ? "Allowed" : "Denied"}
				</span>
			)}
			<ListTime
				at={answer.status === "closed" ? answer.closedAt : answer.decidedAt}
				className="w-16 text-right"
			/>
		</Link>
	);
}
