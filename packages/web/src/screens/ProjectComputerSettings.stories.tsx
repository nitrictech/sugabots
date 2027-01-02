import type {
	ComputerDisk,
	Project,
	ProjectComputer,
	ProjectComputerNetwork,
} from "@sugabots/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { HttpResponse, http } from "msw";
import { type ReactNode, useEffect, useState } from "react";
import { expect, screen, waitFor, within } from "storybook/test";
import preview from "#storybook/preview";
import { chief, storyBots } from "@/shell/story-fixtures.test-support.ts";
import { SettingsPage } from "@/ui/patterns/settings-page.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { storyProjects } from "../story-app.test-support.tsx";
import { ProjectComputerSettings } from "./ProjectComputerSettings.tsx";

const project = storyProjects[0] as Project;
const projectId = project.id;
const computerUrl = `${import.meta.env.VITE_API_URL}/projects/${projectId}/computer`;

const [builder, reviewer] = storyBots;
const bots = [builder, reviewer].filter((bot) => bot !== undefined);

const GB = 1024 ** 3;
const bytes = (gigabytes: number) => Math.round(gigabytes * GB);

/** A 20 GB disk with `usedGB` of it used: two bots' homes, the chats' folders, /tmp, and the system. */
const diskWith = (usedGB: number): ComputerDisk => ({
	usedBytes: bytes(usedGB),
	totalBytes: bytes(20),
	measuredAt: "2026-10-02T05:38:00.000Z",
	folders: [
		{ kind: "chats", bytes: bytes(usedGB * 0.45) },
		{ kind: "home", botId: builder?.id ?? "", bytes: bytes(usedGB * 0.25) },
		{ kind: "temporary", bytes: bytes(usedGB * 0.1) },
		{ kind: "home", botId: reviewer?.id ?? "", bytes: bytes(usedGB * 0.05) },
	],
});

const image =
	"ghcr.io/nitrictech/sugabots-sandbox@sha256:4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";

const running: ProjectComputer = {
	computer: {
		kind: "present",
		state: "running",
		image,
		providerName: "OpenSandbox",
		createdAt: "2026-09-29T09:00:00.000Z",
		lastUsedAt: "2026-10-02T05:40:00.000Z",
		turnsUsing: 0,
		membersWatching: 0,
		upgradeAvailable: false,
		disk: diskWith(6.2),
	},
	providerEnabled: true,
};

const present = (over: Partial<Extract<ProjectComputer["computer"], { kind: "present" }>>) => ({
	...running,
	computer: {
		...(running.computer as Extract<ProjectComputer["computer"], { kind: "present" }>),
		...over,
	},
});

function Preview({ children }: { children: ReactNode }) {
	const [queryClient] = useState(
		() => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } }),
	);
	useEffect(() => () => queryClient.clear(), [queryClient]);
	return (
		<QueryClientProvider client={queryClient}>
			<Surface className="flex min-h-screen flex-col">
				<SettingsPage>{children}</SettingsPage>
			</Surface>
		</QueryClientProvider>
	);
}

const answers = (shown: ProjectComputer) => http.get(computerUrl, () => HttpResponse.json(shown));

const network: ProjectComputerNetwork = {
	mode: "allowed-hosts-only",
	blocking: true,
	workspaceHosts: [
		{ host: "github.com", blockedBy: null },
		{ host: "registry.npmjs.org", blockedBy: null },
	],
	addedHosts: [
		{
			host: "api.stripe.com",
			addedByName: "Sam Rivera",
			blockedBy: null,
		},
	],
};

const meta = preview.meta({
	title: "Views/ProjectComputerSettings",
	component: ProjectComputerSettings,
	tags: ["ai-generated"],
	args: {
		owner: {
			project: {
				...project,
				permissions: {
					...project.permissions,
					resources: { ...project.permissions.resources, manageComputer: true },
				},
			},
		},
		bots,
	},
	parameters: { layout: "fullscreen", docs: { story: { inline: false, height: "520px" } } },
	decorators: [
		(Story, context) => (
			<Preview key={context.id}>
				<Story />
			</Preview>
		),
	],
	beforeEach({ msw }) {
		msw.use(
			answers(running),
			http.get(`${computerUrl}/network`, () => HttpResponse.json(network)),
			http.post(`${computerUrl}/*`, () =>
				HttpResponse.json(
					{ _tag: "InternalServerError", message: "This preview does not change computers." },
					{ status: 500 },
				),
			),
		);
	},
});

/** A running computer, to someone who looks after the project: its image, activity, the two actions, and its hosts. */
export const Running = meta.story({
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("OpenSandbox")).toBeVisible();
		await expect(canvas.getByText(image)).toBeVisible();
		await expect(canvas.getByText("Running")).toBeVisible();
		await expect(canvas.getByText("Reset")).toBeVisible();
		await expect(await canvas.findByText("api.stripe.com")).toBeVisible();
		await expect(canvas.getByLabelText("Add host")).toBeVisible();
	},
});

/** An open desktop alone needs confirmation, even in the member's own direct chats. */
export const DirectChats = meta.story({
	args: { owner: { bot: { ...chief, defaultProjectId: projectId } }, bots: [chief] },
	beforeEach({ msw }) {
		const sessions = ["sam/desktop"];
		msw.use(
			answers({
				...present({
					membersWatching: 1,
					impact: { viewers: ["Sam Rivera (@sam)"], work: [], sessions },
				}),
				grantedBotIds: [chief.id],
			}),
			http.post(`${computerUrl}/force-change`, async ({ request }) => {
				const body = (await request.json()) as { action: string; sessions: string[] };
				if (body.action !== "reset" || body.sessions[0] !== sessions[0])
					return HttpResponse.error();
				return HttpResponse.json({ computer: { kind: "none" }, providerEnabled: true });
			}),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await expect(
			await canvas.findByRole("switch", { name: "Allow Chief to use this computer" }),
		).toBeChecked();
		await userEvent.click(canvas.getByRole("button", { name: /^Reset/ }));
		const dialog = await screen.findByRole("dialog");
		await expect(dialog).toHaveAccessibleDescription(/Sam Rivera .*working files.*Files/);
		await userEvent.click(within(dialog).getByRole("button", { name: "Reset anyway" }));
		await expect(await canvas.findByText("No computer yet")).toBeVisible();
	},
});

/** What a reset deletes and what members can still open in Files. */
export const Reset = meta.story({
	play: async ({ canvas, userEvent }) => {
		await userEvent.click(await canvas.findByRole("button", { name: /^Reset/ }));
		const dialog = await screen.findByRole("dialog", { name: "Reset the computer?" });
		await expect(dialog).toHaveAccessibleDescription(/saved in Files/);
	},
});

/**
 * Its disk, with what each bot's home, the chats' folders and /tmp take of
 * it, largest first, and the rest the system's.
 */
export const Disk = meta.story({
	play: async ({ canvas }) => {
		const disk = await canvas.findByRole("region", { name: "Disk" });
		await expect(within(disk).getByText("6.2 GB of 20 GB used")).toBeVisible();
		await expect(within(disk).getByRole("meter", { name: "Disk used" })).toHaveAttribute(
			"aria-valuenow",
			"31",
		);
		await expect(within(disk).getByText("Chat folders")).toBeVisible();
		await expect(within(disk).getByText(builder?.name ?? "")).toBeVisible();
		await expect(within(disk).getByText("Everything else")).toBeVisible();
		await expect(within(disk).queryByText(/Nearly full|Almost full/)).toBeNull();
	},
});

/** Past 80%: the bar and the share turn amber, and the note says what to do. */
export const DiskNearlyFull = meta.story({
	beforeEach({ msw }) {
		msw.use(answers(present({ disk: diskWith(16.6) })));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("83%")).toBeVisible();
		await expect(canvas.getByText(/^Nearly full/)).toBeVisible();
	},
});

/** Past 90%: red, since commands that write are about to fail. */
export const DiskAlmostFull = meta.story({
	beforeEach({ msw }) {
		msw.use(answers(present({ disk: diskWith(19.4) })));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("97%")).toBeVisible();
		await expect(canvas.getByText(/^Almost full/)).toBeVisible();
	},
});

/** Made before disks were measured, or not on since: nothing to show yet. */
export const DiskNotMeasured = meta.story({
	beforeEach({ msw }) {
		msw.use(answers(present({ disk: null })));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Not measured yet")).toBeVisible();
	},
});

/** Asleep, with an upgrade waiting because the provider now makes computers from another image. */
export const AsleepWithUpgrade = meta.story({
	beforeEach({ msw }) {
		msw.use(answers(present({ state: "asleep", upgradeAvailable: true })));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("Upgrade available")).toBeVisible();
		await expect(canvas.getByText(/Asleep while nobody uses it/)).toBeVisible();
	},
});

/** A Manager can review the active desktops and bot work before interrupting them. */
export const InUse = meta.story({
	beforeEach({ msw }) {
		msw.use(
			answers(
				present({
					turnsUsing: 1,
					membersWatching: 2,
					impact: {
						viewers: ["Sam Rivera (@sam)", "Jay Yu (@jay)"],
						work: [{ bot: "Builder", chat: "Review the launch plan" }],
						sessions: ["sam/desktop", "jay/desktop", "turn/1"],
					},
				}),
			),
		);
	},
	play: async ({ canvas, userEvent }) => {
		await expect(await canvas.findByText("A bot is using it, 2 members watching.")).toBeVisible();
		await userEvent.click(canvas.getByRole("button", { name: /^Upgrade/ }));
		const dialog = await screen.findByRole("dialog", { name: "Upgrade the computer?" });
		await expect(dialog).toHaveAccessibleDescription(
			/Sam Rivera.*Jay Yu.*Builder in “Review the launch plan”.*unsaved changes.*Files/,
		);
		await waitFor(() =>
			expect(within(dialog).getByRole("button", { name: "Cancel" })).toHaveFocus(),
		);
		await expect(within(dialog).getByRole("button", { name: "Upgrade anyway" })).toBeEnabled();
	},
});

/** The provider lost it: the next use makes a new one. */
export const Lost = meta.story({
	beforeEach({ msw }) {
		msw.use(answers(present({ state: "lost", image: null })));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText(/no longer has this computer/)).toBeVisible();
	},
});

/** Nothing made yet. */
export const NoneYet = meta.story({
	beforeEach({ msw }) {
		msw.use(answers({ computer: { kind: "none" }, providerEnabled: true }));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("No computer yet")).toBeVisible();
	},
});

/** Someone in the project who may not change its computer sees how it stands, without the actions. */
export const AsAnEditor = meta.story({
	args: {
		owner: {
			project: {
				...project,
				permissions: {
					...project.permissions,
					resources: { ...project.permissions.resources, manageComputer: false },
				},
			},
		},
	},
	beforeEach({ msw }) {
		msw.use(answers(running));
	},
	play: async ({ canvas }) => {
		await expect(await canvas.findByText("OpenSandbox")).toBeVisible();
		await expect(canvas.queryByText("Reset")).toBeNull();
		await expect(await canvas.findByText("api.stripe.com")).toBeVisible();
		await expect(canvas.queryByLabelText("Add host")).toBeNull();
	},
});
