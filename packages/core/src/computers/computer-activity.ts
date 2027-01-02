import type { ComputerImpact } from "@sugabots/contracts";
import { and, eq, gt, inArray } from "drizzle-orm";
import { DateTime, Effect } from "effect";
import { type Database, query } from "../database/database.ts";
import {
	bot,
	type computer,
	computerLease,
	memberHandle,
	placedChat,
	turn,
	user,
} from "../database/schema.ts";

type Machine = Pick<
	typeof computer.$inferSelect,
	"id" | "workspaceId" | "projectId" | "computerProviderId" | "providerComputerId"
>;

/** A member can have several tabs open, each with its own lease. */
export const activityOf = (machine: Machine) =>
	Effect.gen(function* () {
		const now = yield* DateTime.nowAsDate;
		const leases = yield* query((db) =>
			db
				.select({ kind: computerLease.holderKind, id: computerLease.holderId })
				.from(computerLease)
				.where(
					and(
						eq(computerLease.computerId, machine.id),
						eq(computerLease.providerComputerId, machine.providerComputerId),
						gt(computerLease.expiresAt, now),
					),
				)
				.orderBy(computerLease.holderKind, computerLease.holderId),
		);
		const viewers = new Set<string>();
		const turns = new Map<string, number>();
		for (const lease of leases) {
			const [id = "", execution] = lease.id.split("/");
			if (lease.kind === "viewer") viewers.add(id);
			else turns.set(id, Number(execution));
		}
		return { machine, leases, viewers: [...viewers], turns };
	});

export type Activity = Effect.Success<ReturnType<typeof activityOf>>;

/** Undefined when nobody is using the computer, or when someone who is can't be named. */
export const impactFor = ({ machine, viewers, turns, leases }: Activity) =>
	Effect.gen(function* (): Effect.fn.Return<ComputerImpact | undefined, never, Database> {
		if (!leases.length) return;
		const members =
			viewers.length === 0
				? []
				: yield* query((db) =>
						db
							.select({ name: user.name, handle: memberHandle.handle })
							.from(memberHandle)
							.innerJoin(user, eq(user.id, memberHandle.userId))
							.where(
								and(
									eq(memberHandle.workspaceId, machine.workspaceId),
									inArray(memberHandle.userId, viewers),
								),
							)
							.orderBy(memberHandle.handle),
					);
		const work =
			turns.size === 0
				? []
				: yield* query((db) =>
						db
							.select({
								id: turn.id,
								execution: turn.executionNumber,
								bot: bot.name,
								chat: placedChat.title,
							})
							.from(turn)
							.innerJoin(bot, eq(bot.id, turn.botId))
							.innerJoin(placedChat, eq(placedChat.id, turn.chatId))
							.where(
								and(
									inArray(turn.id, [...turns.keys()]),
									eq(placedChat.projectId, machine.projectId),
									eq(placedChat.workspaceId, machine.workspaceId),
								),
							)
							.orderBy(turn.id),
					);
		if (
			members.length !== viewers.length ||
			work.length !== turns.size ||
			work.some(({ id, execution }) => turns.get(id) !== execution)
		)
			return;
		return {
			viewers: members.map(({ name, handle }) => `${name} (@${handle})`),
			work: work.map(({ bot, chat }) => ({ bot, chat })),
			sessions: leases.map(({ id }) => id),
		};
	});
