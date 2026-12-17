import { ComputerSignIn } from "@sugabots/core/computers/computer-sign-in";
import { query } from "@sugabots/core/database/database";
import { bot as botTable, workspace } from "@sugabots/core/database/schema";
import { ModelProviderStore } from "@sugabots/core/providers/model-providers/model-provider-store";
import { SearchProviderStore } from "@sugabots/core/providers/search-providers/search-provider-store";
import { ServerSettings } from "@sugabots/core/server-settings/server-settings";
import { BotStore } from "@sugabots/core/workspaces/bots/bot-store";
import { PersonalAssistants } from "@sugabots/core/workspaces/bots/personal-assistants";
import { Membership } from "@sugabots/core/workspaces/membership/membership";
import { ProjectStore } from "@sugabots/core/workspaces/projects/project-store";
import { WorkspaceSetup } from "@sugabots/core/workspaces/workspace-setup/workspace-setup";
import { and, eq, type SQL } from "drizzle-orm";
import { Console, Effect, Layer } from "effect";
import { ensureAccount, seedAuthenticationLayer } from "./accounts.ts";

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

const seed = Effect.gen(function* () {
	const serverSettings = yield* ServerSettings.Service;
	if (serverSettings.isProduction) {
		return yield* Effect.die(new Error("The development seed cannot run in production."));
	}
	const projects = yield* ProjectStore.Service;
	const bots = yield* BotStore.Service;
	const memberId = yield* ensureAccount({ name: "Development", email: EMAIL, password: PASSWORD });

	// Made the way the app makes one, so it has its system bots, search
	// provider and the member's Personal Assistant. The system bots are left unset:
	// the seed provisions no model provider, so naming a model would only make
	// them look ready while nothing they need is configured.
	const workspaceId = yield* Membership.createWorkspace(memberId, {
		name: "Development",
		slug: "dev",
	}).pipe(
		Effect.map((created) => created.id),
		Effect.catchTag("SlugTaken", () => idOf(workspace, eq(workspace.slug, "dev"))),
	);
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
			.create(workspaceId, { createdById: memberId, bot: { ...bot, model } })
			.pipe(
				Effect.map((created) => created.id),
				Effect.catchTag("BotNameTaken", () =>
					idOf(botTable, and(eq(botTable.workspaceId, workspaceId), eq(botTable.name, bot.name))),
				),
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
});

/** The id of the one row of `table` matching `where`, which a previous run made. */
const idOf = (table: typeof workspace | typeof botTable, where: SQL | undefined) =>
	Effect.flatMap(
		query((db) => db.select({ id: table.id }).from(table).where(where).limit(1)),
		([row]) => (row ? Effect.succeed(row.id) : Effect.die(new Error("A seeded row is missing"))),
	);

/** The development seed, over the server's infrastructure. */
export const development = seed.pipe(
	Effect.provide(
		Layer.mergeAll(
			ProjectStore.layer,
			BotStore.layer,
			// What a workspace is made with: its providers and the owner's Personal Assistant.
			PersonalAssistants.layer,
			SearchProviderStore.layer,
			ModelProviderStore.layer,
		).pipe(
			Layer.provideMerge(seedAuthenticationLayer),
			// Leaving and deleting go through the bots' computers; the seed never makes one.
			Layer.provideMerge(ComputerSignIn.none),
		),
	),
	Effect.scoped,
);
