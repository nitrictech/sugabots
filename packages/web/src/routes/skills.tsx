import { createRoute } from "@tanstack/react-router";
import { Panes } from "@/shell/Shell.tsx";
import { botRoute } from "./bots.tsx";
import { lazyNamed } from "./lazy-screen.tsx";
import { useBotRouteOwner } from "./owner.ts";
import { decodeRouteId } from "./search.ts";
import { shellRoute } from "./workspace.tsx";

const SkillsLibrary = lazyNamed(
	() => import("@/screens/skills/SkillsLibrary.tsx"),
	"SkillsLibrary",
);
const SkillPage = lazyNamed(() => import("@/screens/skills/SkillPage.tsx"), "SkillPage");
const WriteSkillPage = lazyNamed(() => import("@/screens/skills/WriteSkill.tsx"), "WriteSkillPage");
const BotSkillsPage = lazyNamed(() => import("@/screens/skills/BotSkills.tsx"), "BotSkillsPage");

export const skillsRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/skills",
	loader: SkillsLibrary.preload,
	remountDeps: ({ params }) => params.workspace,
	component: () => {
		const { workspace } = skillsRoute.useParams();
		return (
			<Panes>
				<SkillsLibrary workspace={workspace} />
			</Panes>
		);
	},
});

export const skillRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/skills/$skill",
	loader: SkillPage.preload,
	params: { parse: ({ skill }) => ({ skill: decodeRouteId(skill) }) },
	remountDeps: ({ params }) => [params.workspace, params.skill],
	component: () => {
		const { workspace, skill } = skillRoute.useParams();
		return (
			<Panes>
				<SkillPage workspace={workspace} skillId={skill} />
			</Panes>
		);
	},
});

export const writeSkillRoute = createRoute({
	getParentRoute: () => shellRoute,
	path: "/skills/new",
	loader: WriteSkillPage.preload,
	validateSearch: (search: Record<string, unknown>) => ({
		edit: typeof search.edit === "string" ? search.edit : undefined,
	}),
	remountDeps: ({ params, search }) => [params.workspace, search.edit],
	component: () => {
		const { workspace } = writeSkillRoute.useParams();
		const { edit } = writeSkillRoute.useSearch();
		return (
			<Panes>
				<WriteSkillPage workspace={workspace} skillId={edit} />
			</Panes>
		);
	},
});

export const botSkillsRoute = createRoute({
	getParentRoute: () => botRoute,
	path: "/skills",
	loader: BotSkillsPage.preload,
	remountDeps: ({ params }) => [params.workspace, params.bot],
	component: () => {
		const owner = useBotRouteOwner();
		return owner ? <BotSkillsPage bot={owner.bot} /> : null;
	},
});
