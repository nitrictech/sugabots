import type {
	DirectChatAccess,
	NewProject,
	Project,
	ProjectRole,
	ProjectUpdate,
} from "@sugabots/contracts";
import type { InputOf } from "@sugabots/contracts/operations";
import {
	type QueryClient,
	queryOptions,
	skipToken,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";
import { refreshAutomations } from "@/lib/automations.ts";
import { refreshEveryWorkspaceApprovals } from "@/lib/chats.ts";
import { useRequiredWorkspaceId, useWorkspace } from "@/lib/workspace.ts";

/**
 * The projects this member sees: those they are in and the public
 * ones they could join
 * (`isMember` tells them apart). Each one carries what they may do in it, as
 * the API resolves it.
 *
 * The sidebar, the directory and the routes share this one query: a route
 * resolves its `:project` slug out of the same cached list.
 */
export function useProjects() {
	const workspace = useWorkspace();
	const query = useQuery(projectsQuery(workspace.workspace?.id));

	return {
		...query,
		/** Still resolving if we do not even know the workspace yet. */
		isPending: workspace.isPending || query.isPending,
	};
}

/** The projects of one workspace, which need not be the one being looked at. */
export function projectsQuery(workspaceId: string | undefined) {
	return queryOptions({
		queryKey: ["projects", workspaceId],
		queryFn: workspaceId
			? ({ signal }) =>
					Effect.runPromise(client.api.projects.list({ params: { workspace: workspaceId } }), {
						signal,
					})
			: skipToken,
	});
}

export function findProject(
	projects: readonly Project[] | undefined,
	slug: string,
): Project | undefined {
	return projects?.find((project) => project.slug === slug);
}

/** Makes a project, with its creator in it, and puts it in the sidebar. */
export function useCreateProject() {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	const requiredWorkspaceId = useRequiredWorkspaceId();

	return useMutation({
		mutationFn: (input: NewProject) =>
			Effect.runPromise(
				client.api.projects.create({
					params: { workspace: requiredWorkspaceId() },
					payload: input,
				}),
			),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["projects", workspaceId] }),
	});
}

export function usePinProject() {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return useMutation({
		mutationFn: ({ projectId, pinned }: { projectId: string; pinned: boolean }) =>
			Effect.runPromise(
				client.api.projects.setPinned({ params: { projectId }, payload: { pinned } }),
			),
		onSuccess: () => queries.invalidateQueries({ queryKey: projectsQuery(workspaceId).queryKey }),
	});
}

export function useUpdateProject(projectId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;

	return useMutation({
		mutationFn: (input: ProjectUpdate) =>
			Effect.runPromise(
				client.api.projects.update({ params: { projectId }, payload: { changes: input } }),
			),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["projects", workspaceId] }),
	});
}

export function useDeleteProject() {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;

	return useMutation({
		mutationFn: (projectId: string) =>
			Effect.runPromise(client.api.projects.remove({ params: { projectId } })),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["projects", workspaceId] }),
	});
}

export function useProjectMembers(projectId: string) {
	return useQuery({
		queryKey: ["project-members", projectId, "members"],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.projects.listMembers({ params: { projectId } }), { signal }),
	});
}

/**
 * The members who reach the project: in a project members made, its members; in
 * a bot's default project, whoever reaches the bot.
 */
export function useMembersReachingProject(projectId: string | undefined) {
	return useQuery({
		queryKey: ["project-members", projectId, "reaching"],
		queryFn: projectId
			? ({ signal }) =>
					Effect.runPromise(client.api.projects.listMembersReaching({ params: { projectId } }), {
						signal,
					})
			: skipToken,
	});
}

export function useRequestProjectAccess(projectId: string) {
	return useMutation({
		mutationFn: (target: InputOf<"projects.requestAccess">["target"]) =>
			Effect.runPromise(
				client.api.projects.requestAccess({ params: { projectId }, payload: { target } }),
			),
	});
}

export function useSendProjectListing(projectId: string) {
	return useMutation({
		mutationFn: (memberId: string) =>
			Effect.runPromise(
				client.api.projects.sendListing({ params: { projectId }, payload: { memberId } }),
			),
	});
}

export function useDecideProjectAccess(projectId: string, requestId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return useMutation({
		mutationFn: (decision: "approve" | "deny") =>
			Effect.runPromise(
				client.api.projects.decideAccessRequest({
					params: { projectId, requestId },
					payload: { decision },
				}),
			),
		onSuccess: (_, decision) =>
			Promise.all([
				refreshEveryWorkspaceApprovals(queries),
				...(decision === "approve"
					? [
							refreshMembership(queries, workspaceId, projectId),
							queries.invalidateQueries({ queryKey: ["project-bots", projectId] }),
						]
					: []),
			]),
	});
}

/**
 * Adds a member in the workspace to a project, or takes them out. One mutation for both
 * directions because the caller is one list with an add and a remove on it.
 */
export function usePlaceProjectMember(projectId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;

	return useMutation({
		mutationFn: ({ memberId, member }: { memberId: string; member: boolean }) =>
			Effect.runPromise(
				member
					? client.api.projects.addMember({ params: { projectId }, payload: { memberId } })
					: client.api.projects.removeMember({ params: { projectId, memberId } }),
			),
		onSuccess: () => refreshMembership(queries, workspaceId, projectId),
	});
}

export function useChangeProjectRole(projectId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;
	return useMutation({
		mutationFn: ({ memberId, role }: { memberId: string; role: ProjectRole }) =>
			Effect.runPromise(
				client.api.projects.changeRole({ params: { projectId, memberId }, payload: { role } }),
			),
		onSuccess: () => refreshMembership(queries, workspaceId, projectId),
	});
}

/** Takes you out of a project, and so out of the sidebar. */
export function useLeaveProject(projectId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;

	return useMutation({
		mutationFn: () => Effect.runPromise(client.api.projects.leave({ params: { projectId } })),
		onSuccess: () => refreshMembership(queries, workspaceId, projectId),
	});
}

/** Puts you in a public project, and so in the sidebar. */
export function useJoinProject() {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;

	return useMutation({
		mutationFn: (projectId: string) =>
			Effect.runPromise(client.api.projects.join({ params: { projectId } })),
		onSuccess: (_joined, projectId) => refreshMembership(queries, workspaceId, projectId),
	});
}

/**
 * Fetches again what shows who is in the project `projectId`: the projects,
 * which count its members, and both its members and who reaches it, which
 * share the key `["project-members", projectId]` before their own shape's.
 */
function refreshMembership(
	queries: QueryClient,
	workspaceId: string | undefined,
	projectId: string,
) {
	return Promise.all([
		queries.invalidateQueries({ queryKey: ["projects", workspaceId] }),
		queries.invalidateQueries({ queryKey: ["project-members", projectId] }),
	]);
}

/** The bots added to the project; nothing is asked while `projectId` is undefined. */
export function useProjectBots(projectId: string | undefined) {
	return useQuery({
		queryKey: ["project-bots", projectId],
		queryFn: projectId
			? ({ signal }) =>
					Effect.runPromise(client.api.projects.listBots({ params: { projectId } }), { signal })
			: skipToken,
	});
}

/** Adds a Shared bot to the project, or takes one out. */
export function usePlaceProjectBot(projectId: string) {
	const queries = useQueryClient();
	const workspaceId = useWorkspace().workspace?.id;

	return useMutation({
		mutationFn: ({ botId, added }: { botId: string; added: boolean }) =>
			Effect.runPromise(
				added
					? client.api.projects.addBot({ params: { projectId }, payload: { botId } })
					: client.api.projects.removeBot({ params: { projectId, botId } }),
			),
		// The list of projects counts each one's bots.
		onSuccess: () =>
			Promise.all([
				queries.invalidateQueries({ queryKey: ["projects", workspaceId] }),
				queries.invalidateQueries({ queryKey: ["project-bots", projectId] }),
				refreshAutomations(queries),
			]),
	});
}

/** Fetch on opening so a new model or instructions can never leave a stale Allow on screen. */
export function useProjectAccess(projectId: string, automationId?: string) {
	const access = useQuery({
		queryKey: ["project-access", projectId, automationId],
		queryFn: ({ signal }) =>
			Effect.runPromise(
				automationId
					? client.api.automations.projectAccess({ params: { projectId, automationId } })
					: client.api.projects.directChatAccess({ params: { projectId } }),
				{ signal },
			),
		gcTime: 0,
		staleTime: Infinity,
	});
	const save = useMutation({
		mutationFn: (settings: DirectChatAccess) =>
			Effect.runPromise(
				automationId
					? client.api.automations.setProjectAccess({
							params: { projectId, automationId },
							payload: { settings: { ...settings, default: "deny" } },
						})
					: client.api.projects.setDirectChatAccess({
							params: { projectId },
							payload: { settings },
						}),
			),
	});
	return { access, save };
}
