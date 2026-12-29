import {
	botParticipantOf,
	isReservedGroupHandle,
	type MemberParticipant,
	mentionedHandles,
	type Participant,
	type Project,
} from "@sugabots/contracts";
import { useQuery } from "@tanstack/react-query";
import { type ComponentProps, useMemo, useState } from "react";
import { botsQuery } from "@/lib/bots.ts";
import { failureMessage } from "@/lib/failure.ts";
import {
	useMembersReachingProject,
	usePlaceProjectBot,
	usePlaceProjectMember,
	useProjectBots,
	useRequestProjectAccess,
	useSendProjectListing,
} from "@/lib/projects.ts";
import { useMemberships } from "@/lib/workspace.ts";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Button } from "@/ui/primitives/button.tsx";
import { Row, Stack } from "@/ui/primitives/layout.tsx";
import { Text } from "@/ui/primitives/typography.tsx";
import { ChatComposer, ComposerStrip } from "./ChatComposer.tsx";
import { waitForList } from "./composer-replies.tsx";
import { mentionTargetKey } from "./mentions.tsx";

/**
 * Expand suggestions while writing a project mention. Only the project's own
 * roster decides who will reply, who gets notified and how sent messages read.
 */
export function ProjectChatComposer({
	project,
	members,
	mentionable,
	notice,
	held,
	...composer
}: ComponentProps<typeof ChatComposer> & {
	/** Omitted in a direct chat. */
	project?: Project | undefined;
	/** A loaded chat already has the current members, including the sender. */
	members?: readonly MemberParticipant[] | undefined;
}) {
	const draft = composer.value;
	const looking = project && draft.includes("@") ? project : undefined;
	const workspaceMembers = useMemberships(looking?.workspaceId);
	const workspaceBots = useQuery(botsQuery(looking?.workspaceId));
	// The new-chat page owns its roster's loading and retry states. A new file chat has no roster yet.
	const needsRoster = !members && !composer.newChat;
	const projectMembers = useMembersReachingProject(needsRoster ? looking?.id : undefined);
	const projectBots = useProjectBots(looking?.id);
	const roster = members ?? projectMembers.data;
	const [handled, setHandled] = useState<
		{ key: string; handle: string; result?: string | undefined }[]
	>([]);
	const handles = mentionedHandles(draft).filter((handle) => !isReservedGroupHandle(handle));
	const remaining = handled.filter((item) => handles.includes(item.handle));
	if (remaining.length !== handled.length) setHandled(remaining);

	const outside = useMemo(() => {
		const choices = new Map<string, Participant>();
		if (!looking || !roster || !projectBots.data) return choices;
		const present = new Set([...roster, ...projectBots.data].map((one) => one.id));
		for (const { member, handle } of workspaceMembers.data ?? []) {
			if (!present.has(member.id)) choices.set(handle, { kind: "member", ...member, handle });
		}
		for (const bot of workspaceBots.data ?? []) {
			if (bot.visibility === "public" && bot.permissions.talk && !present.has(bot.id))
				choices.set(bot.handle, botParticipantOf(bot));
		}
		return choices;
	}, [looking, roster, projectBots.data, workspaceMembers.data, workspaceBots.data]);
	// The editor builds a chip for each target. Keep the full workspace directory in the menu.
	const named = handles.flatMap((handle) => outside.get(handle) ?? []);
	const local = outside.size ? mentionable.filter((one) => !outside.has(one.handle)) : mentionable;
	const target = named.find((one) => !remaining.some(({ key }) => key === mentionTargetKey(one)));
	const missing =
		looking &&
		handles.some(
			(handle) =>
				!outside.has(handle) &&
				!roster?.some((member) => member.handle === handle) &&
				!projectBots.data?.some((bot) => bot.handle === handle),
		) &&
		[workspaceMembers, workspaceBots, projectBots, ...(needsRoster ? [projectMembers] : [])].find(
			(list) => !list.data,
		);
	const result = remaining.at(-1)?.result;
	return (
		<ChatComposer
			{...composer}
			mentionable={named.length ? [...local, ...named] : local}
			suggestions={outside.size ? [...local, ...outside.values()] : local}
			held={
				held ||
				(missing &&
					waitForList("mentions", {
						pending: missing.isPending,
						retry: () => void missing.refetch(),
					}).held) ||
				(target && "Review the mention before sending.")
			}
			notice={
				<>
					{notice}
					{project && target ? (
						<ComposerStrip>
							<ProjectMention
								key={mentionTargetKey(target)}
								project={project}
								target={target}
								onDone={(result) =>
									setHandled((previous) => [
										...previous,
										{
											key: mentionTargetKey(target),
											handle: target.handle,
											result,
										},
									])
								}
							/>
						</ComposerStrip>
					) : (
						result && (
							<ComposerStrip>
								<Text role="status">{result}</Text>
							</ComposerStrip>
						)
					)}
				</>
			}
		/>
	);
}

/** The sender can leave a mention as text. A proposed chat needs the named bot before Allow. */
export function ProjectMention({
	project,
	target,
	onDone,
}: {
	project: Project;
	target: Participant;
	/** Omitted when reviewing a new chat, which has its own Deny action. */
	onDone?: (result?: string) => void;
}) {
	const { id, name, kind } = target;
	const member = usePlaceProjectMember(project.id);
	const bot = usePlaceProjectBot(project.id);
	const request = useRequestProjectAccess(project.id);
	const listing = useSendProjectListing(project.id);
	const pending = member.isPending || bot.isPending || request.isPending || listing.isPending;
	const error = member.error ?? bot.error ?? request.error ?? listing.error;
	const canNotify = kind === "member" && project.visibility === "public";
	async function add() {
		// A refreshed roster can unmount the prompt before the mutation finishes.
		try {
			if (kind === "member") await member.mutateAsync({ memberId: id, member: true });
			else await bot.mutateAsync({ botId: id, added: true });
			onDone?.(`Added ${name} to ${project.name}.`);
		} catch {
			// The mutation's error appears alongside the actions.
		}
	}
	const requested = `Asked a Manager to add ${name}.`;
	return (
		<Stack gap={2} className="min-w-0 wrap-anywhere">
			<Text as="p" size="sm" tone="foreground" role="status">
				{name} (@{target.handle}) isn’t in {project.name}. If added, they can read earlier chats and
				files.
				{kind === "bot" && project.botCount === 0 && " The first bot added becomes the default."}
			</Text>
			{canNotify && <Text>“Let them know” emails only the project listing link.</Text>}
			{error && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			<Row gap={2} wrap>
				{project.permissions.addMembersAndBots ? (
					<Button
						type="button"
						size="sm"
						aria-label={`Add ${name} to ${project.name}`}
						disabled={pending}
						onClick={add}
					>
						Add
					</Button>
				) : request.isSuccess ? (
					<Text role="status">{requested}</Text>
				) : (
					<Button
						type="button"
						size="sm"
						disabled={pending}
						onClick={() => request.mutate({ kind, id }, { onSuccess: () => onDone?.(requested) })}
					>
						Ask a Manager
					</Button>
				)}
				{canNotify && (
					<Button
						type="button"
						size="sm"
						variant="secondary"
						disabled={pending}
						onClick={() =>
							listing.mutate(id, {
								onSuccess: () => onDone?.(`Sent ${name} the project listing link.`),
							})
						}
					>
						Let them know
					</Button>
				)}
				{onDone && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={pending}
						onClick={() => onDone()}
					>
						Dismiss
					</Button>
				)}
			</Row>
		</Stack>
	);
}
