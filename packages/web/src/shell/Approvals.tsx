import { Bell, ChevronRight } from "@nitric/suga-icons";
import type { AnsweredApproval, ApprovalRequest, ProjectAccessRequest } from "@sugabots/contracts";
import { Link } from "@tanstack/react-router";
import { type Ref, useEffect, useId, useRef, useState } from "react";
import { useApprovalToolSource, useAskedIn } from "@/lib/approval-tool-source.ts";
import { closedApprovalMessage } from "@/lib/approvals.ts";
import { useReviewToolCall } from "@/lib/chat-query.ts";
import { useWorkspaceApprovals } from "@/lib/chats.ts";
import { failureMessage } from "@/lib/failure.ts";
import { approvalLink, projectLink } from "@/lib/links.ts";
import { formatListTime } from "@/lib/list-time.ts";
import { useDecideProjectAccess, useProjects } from "@/lib/projects.ts";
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
import { SpacedText } from "@/ui/primitives/spaced-text.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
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
	const requests = approvals.data?.accessRequests ?? [];
	const hasWaiting = waiting.length > 0 || requests.length > 0;
	const answered = approvals.data?.answered ?? [];
	const hasResolved = answered.length > 0;
	const empty = approvals.isSuccess && !hasWaiting && !hasResolved;
	const description = "Requests from bots and members appear here for you to review.";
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
			loading={approvals.isPending}
			empty={empty && { title: "Nothing waiting on you", icon: <Bell />, description }}
			place={{ kind: "tab" }}
		>
			{!empty && (
				<DirectoryBody>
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
					{approvals.isSuccess && !hasWaiting && hasResolved && (
						<EmptyState title="Nothing waiting on you" compact>
							{description}
						</EmptyState>
					)}
					{approvals.isSuccess && hasWaiting && (
						<section aria-labelledby={waitingHeading} className="flex flex-col gap-2.5">
							<Heading level={2} variant="section" id={waitingHeading} className="mx-0.5">
								Waiting on you
							</Heading>
							<ul className="flex flex-col gap-3">
								{requests.map((request) => (
									<li key={request.id}>
										<AccessRequest request={request} />
									</li>
								))}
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

/** A Manager reviews the proposed addition without receiving the sender's draft. */
function AccessRequest({ request }: { request: ProjectAccessRequest }) {
	const { projectId, projectName, projectSlug, requestedBy, kind, name, handle } = request;
	const title = useId();
	const answer = useDecideProjectAccess(projectId, request.id);
	const project = useProjects().data?.find((one) => one.id === projectId);
	return (
		<Surface
			as="article"
			aria-labelledby={title}
			variant="card"
			padding={4}
			className="wrap-anywhere"
		>
			<Stack gap={3}>
				<Row wrap justify="between" gap={1}>
					<Heading level={3} size="base" id={title}>
						Add {name} to {projectName}?
					</Heading>
					<Link
						{...projectLink({ slug: projectSlug })}
						className={buttonVariants({ variant: "link", size: "sm", className: "max-w-full" })}
					>
						<Text className="truncate">/projects/{projectSlug}</Text>
					</Link>
				</Row>
				<Text as="p" size="sm">
					{requestedBy} asked to add {kind === "bot" && "the Shared bot "}@{handle}. If approved,{" "}
					{name} can read earlier chats and files.
					{kind === "bot" && project?.botCount === 0 && " The first bot added becomes the default."}
				</Text>
				{answer.error && <Alert variant="destructive">{failureMessage(answer.error)}</Alert>}
				<Row wrap gap={2}>
					<Button disabled={answer.isPending} onClick={() => answer.mutate("approve")}>
						Approve
					</Button>
					<Button
						variant="secondary"
						disabled={answer.isPending}
						onClick={() => answer.mutate("deny")}
					>
						Deny
					</Button>
				</Row>
			</Stack>
		</Surface>
	);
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
					{toolSourceName !== action && (
						<Text tone="muted" size="sm">
							{toolSourceName}
						</Text>
					)}
					<Text tone="muted" size="xs">
						{hostRequest ? (
							<SpacedText parts={[hostRequest.description, asked]} />
						) : (
							`${bot.name} asked ${asked}`
						)}
					</Text>
				</Stack>
				<Text tone="muted" className="shrink-0 self-center">
					<ChevronRight aria-hidden />
				</Text>
			</ListRow>
			<div className="px-4 py-3">
				<ApprovalDestination
					botName={bot.name}
					call={call}
					connectorUrl={connector?.url}
					connectorChanged={connector?.changed}
				/>
				{!call.approval?.instructionVisibility && <FoldedRequest call={call} />}
				<Row wrap justify="between" gap={3} className="mt-3 max-md:flex-col max-md:items-stretch">
					{call.approval?.instructionVisibility ? (
						<Link {...approvalLink(request)} className={buttonVariants()}>
							Review instructions
						</Link>
					) : (
						<PendingApprovalAnswer request={request} actionLabel={action} review={review} />
					)}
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
	const { action, hostRequest, toolSourceName } = useApprovalToolSource(request, false);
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
							toolSourceName !== action ? toolSourceName : undefined,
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
