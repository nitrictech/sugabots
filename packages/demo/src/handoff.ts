import type { WorkspaceDetails } from "@sugabots/contracts";
import { SessionAuthentication } from "@sugabots/core/authentication/session";
import { query } from "@sugabots/core/database/database";
import { workspace } from "@sugabots/core/database/schema";
import { Membership } from "@sugabots/core/workspaces/membership/membership";
import { eq } from "drizzle-orm";
import { Effect } from "effect";

/**
 * What a demo command's directory part hands its workspace part: the
 * workspace to run in, the accounts to copy in as members beforehand
 * (beyond its owner, whom creating it copied), and the command's own
 * input. It crosses an RPC, so it holds plain data only.
 */
export interface Handoff<Input> {
	readonly workspaceId: string;
	readonly members: readonly string[];
	readonly input: Input;
}

/** A session as the directory has it: never its token. */
export interface SignedIn {
	readonly userId: string;
	readonly session: string;
}

/**
 * The id of the workspace `details.slug` names, made for `ownerId` first if
 * there is none: by the directory when the server has one, so the workspace
 * gets its own database, and directly in a single database otherwise.
 */
export const ensureWorkspace = (ownerId: string, details: WorkspaceDetails) =>
	Effect.gen(function* () {
		const host = yield* Membership.Host;
		if (!host) {
			return yield* Membership.createWorkspace(ownerId, details).pipe(
				Effect.map((created) => created.id),
				Effect.catchTag("SlugTaken", () => workspaceIdBySlug(details.slug)),
			);
		}
		if (host.kind !== "directory") {
			return yield* Effect.die(new Error("Only the directory creates workspaces"));
		}
		const created = yield* Effect.promise(() => host.create(ownerId, details));
		return created ? created.id : yield* workspaceIdBySlug(details.slug);
	});

/** The id of the workspace with `slug`, from the directory's listing of workspaces. */
export const workspaceIdBySlug = (slug: string) =>
	Effect.flatMap(
		query((db) => db.select({ id: workspace.id }).from(workspace).where(eq(workspace.slug, slug))),
		([row]) =>
			row ? Effect.succeed(row.id) : Effect.die(new Error(`There is no workspace ${slug}`)),
	);

/**
 * The principal for `signedIn`, through the server's own session
 * authentication: in a workspace's database, the directory checked it.
 */
export const principalOf = (signedIn: SignedIn) =>
	Effect.gen(function* () {
		const sessions = yield* SessionAuthentication.Service;
		return yield* sessions.authenticate(new Headers()).pipe(
			Effect.provideService(SessionAuthentication.Cookies, {
				read: () => Effect.succeed(signedIn),
			}),
		);
	}).pipe(Effect.orDie);
