import { handleFromName } from "@sugabots/contracts";
import { ComputerSignIn } from "@sugabots/core/computers/computer-sign-in";
import { query } from "@sugabots/core/database/database";
import { bot as botTable } from "@sugabots/core/database/schema";
import { ModelProviderStore } from "@sugabots/core/providers/model-providers/model-provider-store";
import { SearchProviderStore } from "@sugabots/core/providers/search-providers/search-provider-store";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { BotStore } from "@sugabots/core/workspaces/bots/bot-store";
import { StarterBots } from "@sugabots/core/workspaces/bots/starter-bots";
import { ProjectStore } from "@sugabots/core/workspaces/projects/project-store";
import { WorkspaceSetup } from "@sugabots/core/workspaces/workspace-setup/workspace-setup";
import { and, eq } from "drizzle-orm";
import { Console, Effect, Layer } from "effect";
import { ensureAccount, seedAuthenticationLayer } from "./accounts.ts";
import { ensureWorkspace, type Handoff } from "./handoff.ts";

/**
 * Development seed: the smallest amount of data that makes the app worth
 * opening. Run as `command(["development"])` (see `command.ts`).
 *
 * It creates an account you can sign in as, the workspace everything else
 * hangs off, the membership joining them, the member's Personal Assistant,
 * a project, and three bots: two personal to the member and one public bot in
 * the project.
 *
 * Every step must be idempotent, because this is run repeatedly against a
 * database that already has data in it, not only against an empty one.
 */

const EMAIL = "dev@sugabots.local";
const PASSWORD = "development";

interface Seeded {
	readonly memberId: string;
}

/** What a workspace is made with: its providers and the owner's Personal Assistant. */
const workspaceStores = Layer.mergeAll(
	ProjectStore.layer,
	BotStore.layer,
	StarterBots.layer,
	SearchProviderStore.layer,
	ModelProviderStore.layer,
).pipe(
	// Leaving and deleting go through the bots' computers; the seed never makes one.
	Layer.provideMerge(ComputerSignIn.none),
);

/** The development seed's part in the directory: the account, and the workspace it administers. */
export const developmentAccounts = Effect.gen(function* () {
	const serverSettings = yield* ServerSettings.Service;
	if (serverSettings.isProduction) {
		return yield* Effect.die(new Error("The development seed cannot run in production."));
	}
	const memberId = yield* ensureAccount({ name: "Development", email: EMAIL, password: PASSWORD });
	// Made the way the app makes one, so it has its system bots, search
	// provider and the member's Personal Assistant. The system bots are left unset:
	// the seed provisions no model provider, so naming a model would only make
	// them look ready while nothing they need is configured.
	const workspaceId = yield* ensureWorkspace(memberId, { name: "Development", slug: "dev" });
	const handoff: Handoff<Seeded> = { workspaceId, members: [], input: { memberId } };
	return handoff;
}).pipe(
	Effect.provide(workspaceStores.pipe(Layer.provideMerge(seedAuthenticationLayer))),
	Effect.scoped,
);

/** The development seed's part in the workspace's database: its project and bots. */
export const developmentWorkspace = ({ workspaceId, input: { memberId } }: Handoff<Seeded>) =>
	Effect.gen(function* () {
		const projects = yield* ProjectStore.Service;
		const bots = yield* BotStore.Service;
		// The seed stands in for setting it up, so it opens straight into the app.
		yield* WorkspaceSetup.recordSetUp(workspaceId);

		const model = "claude-sonnet-4-20250514";
		for (const seedling of [
			{
				name: "Linear Handler",
				color: "green" as const,
				eyes: "pill" as const,
				shape: "squircle" as const,
				description: "Reads and writes Linear on the team's behalf.",
				visibility: "personal" as const,
				leadsSupport: false,
			},
			{
				name: "Issue Triager",
				color: "purple" as const,
				eyes: "dot" as const,
				shape: "hexagon" as const,
				description: "Sorts incoming issues every weekday morning.",
				visibility: "personal" as const,
				leadsSupport: false,
			},
			{
				name: "Customer Research",
				color: "orange" as const,
				eyes: "arc" as const,
				shape: "blob" as const,
				description: "Digs through calls and notes for what customers asked for.",
				visibility: "public" as const,
				leadsSupport: true,
			},
		]) {
			const { leadsSupport, ...bot } = seedling;
			const botId = yield* bots
				.create(workspaceId, {
					createdById: memberId,
					bot: { ...bot, handle: handleFromName(bot.name), model },
				})
				.pipe(
					Effect.map((created) => created.id),
					Effect.catchTag("BotNameTaken", () => botIdOf(workspaceId, memberId, bot.name)),
				);
			if (!leadsSupport) continue;
			yield* projects
				.create(workspaceId, {
					creatorId: memberId,
					name: "Support",
					slug: "support",
					leadBotId: botId,
				})
				.pipe(
					Effect.catchTag("ProjectSlugTaken", () => Effect.void),
					Effect.catchTag("BotNotPublic", Effect.die),
				);
		}

		yield* Console.log(`workspace dev, administered by ${EMAIL} (password: ${PASSWORD})`);
		yield* Console.log("project Support, and three bots: two personal, one public leading Support");
	}).pipe(Effect.provide(workspaceStores), Effect.scoped);

/** The id of the bot `name`, which a previous run made. */
const botIdOf = (workspaceId: string, memberId: string, name: string) =>
	Effect.flatMap(
		query((db) =>
			db
				.select({ id: botTable.id })
				.from(botTable)
				.where(
					and(
						eq(botTable.workspaceId, workspaceId),
						eq(botTable.createdById, memberId),
						eq(botTable.name, name),
						eq(botTable.deleted, false),
					),
				)
				.limit(1),
		),
		([row]) => (row ? Effect.succeed(row.id) : Effect.die(new Error("A seeded bot is missing"))),
	);
