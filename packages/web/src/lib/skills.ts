import type { Bot, SkillSummary, SkillVisibility } from "@sugabots/contracts";
import type { InputOf } from "@sugabots/contracts/operations";
import { isApiFailure } from "@sugabots/sdk";
import {
	queryOptions,
	skipToken,
	useMutation,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { Effect } from "effect";
import { client } from "@/api.ts";
import { failureMessage } from "@/lib/failure.ts";
import { useWorkspace } from "@/lib/workspace.ts";

export function useSkills() {
	const workspace = useWorkspace().workspace?.id;
	return useQuery({
		queryKey: ["skills", "library", workspace],
		queryFn: workspace
			? ({ signal }) =>
					Effect.runPromise(client.api.skills.list({ params: { workspace } }), { signal })
			: skipToken,
	});
}

export function useSkill(skillId: string) {
	const library = useSkills();
	const inWorkspace = library.data?.some(({ id }) => id === skillId);
	const skill = useQuery({
		queryKey: ["skills", "detail", skillId],
		queryFn: inWorkspace
			? ({ signal }) =>
					Effect.runPromise(client.api.skills.get({ params: { skillId }, query: {} }), { signal })
			: skipToken,
	});
	return {
		data: inWorkspace ? skill.data : undefined,
		error: library.error ?? skill.error,
		isPending: library.isPending || (inWorkspace === true && skill.isPending),
	};
}

export function useSkillHistory(skillId: string) {
	return useQuery({
		queryKey: ["skills", "history", skillId],
		queryFn: ({ signal }) =>
			Effect.runPromise(client.api.skills.history({ params: { skillId } }), { signal }),
	});
}

export function botSkillsQuery(botId: string | undefined) {
	return queryOptions({
		queryKey: ["skills", "bot", botId],
		queryFn: botId
			? ({ signal }) =>
					Effect.runPromise(client.api.bots.listSkills({ params: { botId } }), { signal })
			: skipToken,
	});
}

export function useCreateSkill() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: ({ workspace, ...payload }: InputOf<"skills.create">) =>
			Effect.runPromise(client.api.skills.create({ params: { workspace }, payload })),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["skills"] }),
	});
}

export function useUpdateSkill(skillId: string) {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: (payload: Omit<InputOf<"skills.update">, "skillId">) =>
			Effect.runPromise(client.api.skills.update({ params: { skillId }, payload })),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["skills"] }),
	});
}

export function useDeleteSkills() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: ({ workspace, skillIds }: InputOf<"skills.delete">) =>
			Effect.runPromise(client.api.skills.delete({ params: { workspace }, query: { skillIds } })),
		onSuccess: () => queries.invalidateQueries({ queryKey: ["skills"] }),
	});
}

export function useChangeBotSkill() {
	const queries = useQueryClient();
	return useMutation({
		mutationFn: ({
			botId,
			skillId,
			attached,
		}: {
			botId: string;
			skillId: string;
			attached: boolean;
		}) => {
			const params = { botId, skillId };
			return Effect.runPromise(
				attached ? client.api.bots.addSkill({ params }) : client.api.bots.removeSkill({ params }),
			);
		},
		onSuccess: () => queries.invalidateQueries({ queryKey: ["skills"] }),
	});
}

export function botKeepsSkill(
	bot: Bot,
	skill: Pick<SkillSummary, "createdBy">,
	visibility: SkillVisibility,
) {
	return (
		visibility === "public" ||
		(bot.visibility !== "public" &&
			skill.createdBy !== null &&
			bot.createdBy?.id === skill.createdBy.id)
	);
}

export function skillSaveMessage(error: unknown) {
	if (isApiFailure(error) && error.error?._tag === "SkillStale") {
		return "Someone else changed this skill. Open it again to see the latest version before saving.";
	}
	return failureMessage(error);
}

export function skillInstructions(skillMd: string) {
	const frontmatter = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(skillMd);
	return skillMd.slice(frontmatter?.[0].length ?? 0);
}
