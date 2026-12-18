import type { AnsweredApproval, ApprovalRequest } from "@sugabots/contracts";
import { Link, linkOptions } from "@tanstack/react-router";
import { Bell, ChevronRight, Settings2 } from "lucide-react";
import { type Ref, useEffect, useId, useRef, useState } from "react";
import {
	hostRequestPresentation,
	useApprovalToolSource,
	useAskedIn,
} from "@/lib/approval-tool-source.ts";
import { closedApprovalMessage } from "@/lib/approvals.ts";
import { useReviewToolCall } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import { settingsSectionLink } from "@/lib/links.ts";
import { formatListTime } from "@/lib/list-time.ts";
import { stepLabel } from "@/lib/tool-names.ts";
import { PendingApprovalAnswer, RequestChatLink } from "@/screens/ApprovalPage.tsx";
import { ConnectorMark } from "@/screens/connector-mark.tsx";
import { ApprovalDestination, FoldedRequest } from "@/screens/ToolApprovalCard.tsx";
import { awaitsApproval } from "@/screens/tool-activity.ts";
import { BotAvatar } from "@/shell/Bot.tsx";
import { DirectoryBody, DirectoryGroup, DirectoryRow, Page } from "@/shell/Page.tsx";
import { EmptyState } from "@/ui/patterns/empty-state.tsx";
import { Alert, AlertTitle } from "@/ui/primitives/alert.tsx";
import { Badge } from "@/ui/primitives/badge.tsx";
import { Button, buttonVariants } from "@/ui/primitives/button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { ListRow } from "@/ui/primitives/list-row.tsx";
import { Skeleton } from "@/ui/primitives/skeleton.tsx";
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/primitives/tooltip.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

/** How many resolved requests to show before the member asks for more. */
const ANSWERED_SHOWN = 10;

/**
 * Approvals: every request waiting on the member across the workspace, each
 * answered where it stands, then the latest answered, each of which opens in
 * full.
 */
export function Approvals() {
	const approvals = useWorkspaceApprovals();
	const waitingHeading = useId();
	const waiting = approvals.data?.waiting ?? [];
	const answered = approvals.data?.answered ?? [];
	const hasResolved = answered.length > 0;
	const empty = approvals.isSuccess && waiting.length === 0 && !hasResolved;
	const description = "Bots ask here before they do anything you need to allow.";
	const [showAll, setShowAll] = useState(false);
	const answeredShown = showAll ? answered : answered.slice(0, ANSWERED_SHOWN);
	const firstOlder = useRef<HTMLAnchorElement>(null);

	// The button disappears when its requests appear. Keep keyboard focus in the list.
	useEffect(() => {
		if (showAll) firstOlder.current?.focus();
	}, [showAll]);

	return (
		<Page
			title="Approvals"
			empty={empty && { title: "Nothing waiting on you", icon: <Bell />, description }}
			place={{ kind: "tab" }}
			actions={
				<Tooltip>
					<TooltipTrigger
						render={
							<Link
								{...settingsSectionLink("notifications")}
								className={buttonVariants({
									variant: "ghost",
									className: "max-md:min-h-11 max-md:min-w-11",
								})}
							/>
						}
					>
						<Settings2 />
						<span className="max-md:sr-only">Notification settings</span>
					</TooltipTrigger>
					<TooltipContent>Notification settings</TooltipContent>
				</Tooltip>
			}
		>
			{!empty && (
				<DirectoryBody>
					{approvals.isPending && (
						<Stack role="status" aria-label="Loading approvals" gap={3}>
							<Skeleton aria-hidden className="h-4 w-28" />
							<Skeleton aria-hidden className="h-44" />
						</Stack>
					)}
					{approvals.isError && (
						<Alert variant="destructive">
							<Row wrap gap={2} justify="between">
								<AlertTitle>Couldn't load approvals.</AlertTitle>
								<Button
									variant="secondary"
									size="sm"
									disabled={approvals.isFetching}
									onClick={() => void approvals.refetch()}
								>
									Try again
								</Button>
							</Row>
						</Alert>
					)}
					{approvals.isSuccess && waiting.length === 0 && hasResolved && (
						<EmptyState title="Nothing waiting on you" compact>
							{description}
						</EmptyState>
					)}
					{approvals.isSuccess && waiting.length > 0 && (
						<section aria-labelledby={waitingHeading} className="flex flex-col gap-2.5">
							<Heading level={2} variant="section" id={waitingHeading} className="mx-0.5">
								Waiting on you
							</Heading>
							<ul className="flex flex-col gap-3">
								{waiting.map((request) => (
									<li key={request.call.id}>
										<WaitingCard request={request} />
									</li>
								))}
							</ul>
						</section>
					)}
					{approvals.isSuccess && hasResolved && (
						<DirectoryGroup heading="Resolved">
							{answeredShown.map((request, index) => (
								<ResolvedRow
									key={request.call.id}
									request={request}
									ref={index === ANSWERED_SHOWN ? firstOlder : undefined}
								/>
							))}
							{answered.length > answeredShown.length && (
								<li className="flex justify-center">
									<Button variant="ghost" onClick={() => setShowAll(true)}>
										Show {answered.length - answeredShown.length} more
									</Button>
								</li>
							)}
						</DirectoryGroup>
					)}
				</DirectoryBody>
			)}
		</Page>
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
		<Surface
			as="article"
			aria-label={`${bot.name}: ${action}`}
			variant="card"
			className="wrap-anywhere"
		>
			<ListRow render={<Link {...approvalLink(request)} />} className="items-start">
				{hostRequest ? (
					<ConnectorMark name={action} icon={hostRequest.icon} size="md" />
				) : connector ? (
					<ConnectorMark name={toolSourceName} markId={connector.markId} size="md" />
				) : (
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />
				)}
				<Stack gap={1} className="-mt-1 min-w-0 flex-1">
					<Heading level={3} size="base">
						{action}
					</Heading>
					<Text tone="muted" size="xs">
						{hostRequest ? (
							<SpacedText parts={[hostRequest.description, asked]} />
						) : (
							`${bot.name} asked ${asked}`
						)}
					</Text>
				</Stack>
				<Text tone="muted" className="shrink-0 self-center">
					<ChevronRight aria-hidden size={16} />
				</Text>
			</ListRow>
			<div className="px-4 py-3">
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
				<Row wrap justify="between" gap={3} className="mt-3 max-md:flex-col max-md:items-stretch">
					<PendingApprovalAnswer request={request} actionLabel={action} review={review} />
					<RequestChatLink
						request={request}
						project={project}
						className={buttonVariants({ variant: "ghost", size: "sm", className: "max-md:hidden" })}
					/>
				</Row>
			</div>
		</Surface>
	);
}

/** A resolved request: who asked, what it would have done, and how it ended. */
function ResolvedRow({
	request,
	ref,
}: {
	request: AnsweredApproval;
	ref?: Ref<HTMLAnchorElement>;
}) {
	const { bot, answer, call } = request;
	const action = stepLabel(call.tool);
	const hostRequest = hostRequestPresentation(call.tool, bot.name);
	const at = answer.status === "closed" ? answer.closedAt : answer.decidedAt;
	return (
		<DirectoryRow
			render={<Link {...approvalLink(request)} ref={ref} />}
			icon={
				hostRequest ? (
					<ConnectorMark name={action} icon={hostRequest.icon} size="md" />
				) : (
					<BotAvatar color={bot.color} eyes={bot.eyes} shape={bot.shape} size={24} />
				)
			}
			name={action}
			details={
				<>
					<SpacedText
						parts={[
							hostRequest?.description ?? bot.name,
							<time key="time" dateTime={at}>
								{formatListTime(new Date(at), new Date())}
							</time>,
						]}
					/>
					{answer.status === "closed" && (
						<span className="block">{closedApprovalMessage(call, bot.name)}</span>
					)}
				</>
			}
			status={
				answer.status !== "closed" && (
					<Badge variant="secondary">{answer.status === "allowed" ? "Allowed" : "Denied"}</Badge>
				)
			}
		/>
	);
}
