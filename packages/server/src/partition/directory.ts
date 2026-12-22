import type { DurableObjectStorage } from "@cloudflare/workers-types";
import type { NotificationLevel, Workspace, WorkspaceDetails } from "@sugabots/contracts";
import type { Audience } from "@sugabots/core/database/events/audience";
import { Ids, isUuid, workspaceKey } from "@sugabots/core/ids/ids";
import { Clock, Effect } from "effect";
import type { Placement } from "../index.ts";
import { type Profile, profileOf } from "./identity.ts";
import { type Creation, reserveWorkspace, resolveWorkspace } from "./listing.ts";
import { batchSize, retryAt } from "./protocol.ts";
import type { Control } from "./workspace.ts";

interface Target {
	provision(owner: Profile, details: WorkspaceDetails): Promise<Workspace>;
	confirmSlug(): Promise<string | undefined>;
	mayStillBeTold(memberId: string, audience: Audience.Group): Promise<boolean>;
	invited(email: string): Promise<boolean>;
	receive(controls: Control[]): Promise<number>;
}

const destinationsPerPass = 16;

/** Global account data and the minimal information required for discovery.
 * A name or routing hint identifies an object, never a permission.
 */
export class Directory {
	readonly #ids = Effect.runSync(Ids.make);
	readonly #clock = Effect.runSync(Clock.Clock);
	readonly #storage: DurableObjectStorage;
	readonly #workspace: (id: string) => Target;
	readonly #sending = new Map<string, Promise<void>>();

	constructor(storage: DurableObjectStorage, workspace: (id: string) => Target) {
		this.#storage = storage;
		this.#workspace = workspace;
	}

	/** A local workerd installation has one alarm index per namespace.
	 * Opening a database repairs a missing index entry. Once per host boot,
	 * schedule the existing delivery queue to also visit idle workspaces
	 * and those still finishing deletion. Never run this scan on Cloudflare.
	 */
	reopenOnBoot(boot: string) {
		const storage = this.#storage;
		if (storage.kv.get("host-boot") === boot) return;
		storage.transactionSync(() => {
			storage.sql.exec("update workspace_route set send_at=0 where phase in ('active','cleaning')");
			storage.kv.put("host-boot", boot);
		});
	}

	placement(): Placement {
		const sql = this.#storage.sql;
		return {
			host: {
				kind: "directory",
				create: async (ownerId, details) => {
					const initial = { ownerId, details };
					const id = reserveWorkspace(
						this.#storage,
						initial,
						() => Effect.runSync(this.#ids.next),
						this.#clock.currentTimeMillisUnsafe(),
					);
					if (!id) return;
					return this.#provision(id, initial);
				},
			},
			authority: {
				mayStillBeTold: (memberId, audience) => {
					const resource =
						audience.kind === "chat"
							? audience.chat
							: audience.kind === "approval"
								? audience.toolCall
								: undefined;
					if (!resource || !isUuid(resource)) return Promise.resolve(false);
					const id = resolveWorkspace(sql, { kind: "key", key: workspaceKey(resource) });
					return id
						? this.#workspace(id).mayStillBeTold(memberId, audience)
						: Promise.resolve(false);
				},
			},
			invited: async (email) => {
				// A canceled invitation whose listing is in transit must not
				// open registration. Check the authority before admitting.
				const candidates = sql
					.exec<{ id: string }>(
						`select distinct workspace_id as id from invitation
					where email=? and status='pending' and expires_at>?`,
						email.toLowerCase(),
						this.#clock.currentTimeMillisUnsafe(),
					)
					.toArray();
				for (const { id } of candidates) if (await this.#workspace(id).invited(email)) return true;
				return false;
			},
			// The sidebar reads these at sign-in. One indexed lookup keeps
			// opening a tab from waking every workspace the member belongs to.
			overrides: (memberId) =>
				sql
					.exec<{
						projectId: string | null;
						botId: string | null;
						defaultOfBotId: string | null;
						level: NotificationLevel | null;
						mutedUntil: number | null;
					}>(
						`select n.project_id as projectId,n.bot_id as botId,n.default_of_bot_id as defaultOfBotId,
				n.level,n.muted_until as mutedUntil from notification_place n join membership m
				on m.workspace_id=n.workspace_id and m.user_id=n.member_id
				where n.member_id=? and m.leaving=0`,
						memberId,
					)
					.toArray()
					.map((row) => ({
						...row,
						mutedUntil: row.mutedUntil === null ? null : new Date(row.mutedUntil),
					})),
		};
	}

	#provision(id: string, initial: Creation) {
		return this.#workspace(id).provision(
			profileOf(this.#storage.sql, initial.ownerId),
			initial.details,
		);
	}

	/** Re-enter a creation cut off between commits. A rename's local
	 * transaction holds its input gate while taking the reservation. The
	 * later read from this object sees its commit or rollback. The directory
	 * never holds a transaction open while calling a workspace.
	 */
	async repair() {
		const sql = this.#storage.sql;
		const claims = sql
			.exec<{ id: string; initial: string | null; claim: string; slug: string; failures: number }>(
				`select c.workspace_id as id,r.initial,c.claim_id as claim,c.slug,c.failures
			from slug_claim c join workspace_route r on r.id=c.workspace_id
			where c.retry_at<=? order by c.retry_at limit ?`,
				this.#clock.currentTimeMillisUnsafe(),
				destinationsPerPass,
			)
			.toArray();
		await Promise.all(
			claims.map(async ({ id, initial, claim, slug, failures }) => {
				try {
					if (initial !== null) {
						await this.#provision(id, JSON.parse(initial));
					} else if ((await this.#workspace(id).confirmSlug()) !== slug) {
						sql.exec("delete from slug_claim where workspace_id=? and claim_id=?", id, claim);
					}
				} catch (error) {
					// The workspace may have committed before losing its reply.
					// Releasing the slug on a timeout would let a different workspace
					// take it. Retry this one independently with a bounded backoff.
					console.error("Workspace setup or rename needs another attempt", id, error);
					sql.exec(
						"update slug_claim set failures=failures+1,retry_at=? where workspace_id=? and claim_id=?",
						retryAt(failures, this.#clock.currentTimeMillisUnsafe()),
						id,
						claim,
					);
				}
			}),
		);
	}

	get nextDelivery(): number | null {
		return this.#storage.sql
			.exec<{ at: number | null }>(`select min(due) as "at" from (
			select min(retry_at) as due from slug_claim
			union all select min(send_at) from workspace_route where send_at is not null
		)`)
			.one().at;
	}

	/** Bound the RPC fan-out. Any unfinished batch gets another alarm
	 * immediately. A blocked destination can only delay its own queue. */
	async flush() {
		const sql = this.#storage.sql;
		const targets = sql
			.exec<{ id: string }>(
				`select id from workspace_route
			where send_at<=? order by send_at limit ?`,
				this.#clock.currentTimeMillisUnsafe(),
				destinationsPerPass,
			)
			.toArray();
		await Promise.all(targets.map(({ id }) => this.#send(id)));
	}

	#send(id: string) {
		const sql = this.#storage.sql;
		const before = this.#sending.get(id) ?? Promise.resolve();
		const send = before
			.catch(() => {})
			.then(async () => {
				const target = sql
					.exec<{ failures: number }>(
						"select send_failures as failures from workspace_route where id=? and send_at<=?",
						id,
						this.#clock.currentTimeMillisUnsafe(),
					)
					.toArray()[0];
				if (!target) return;
				const rows = sql
					.exec<{ seq: number; memberId: string; sessionId: string | null }>(
						`select seq,user_id as memberId,session_id as sessionId
				from workspace_outbox where workspace_id=? order by seq limit ?`,
						id,
						batchSize,
					)
					.toArray();
				try {
					// An empty batch only opens the database after a host restart.
					const batch: Control[] = rows.map(({ seq, memberId, sessionId }) =>
						sessionId
							? { seq, memberId, sessionId }
							: { seq, memberId, profile: profileOf(sql, memberId) },
					);
					const through = await this.#workspace(id).receive(batch);
					if (rows.length && through !== rows.at(-1)?.seq)
						throw new Error("Workspace did not accept the batch");
					this.#storage.transactionSync(() => {
						sql.exec("delete from workspace_outbox where workspace_id=? and seq<=?", id, through);
						sql.exec(
							`update workspace_route set send_failures=0,send_at=case
						when exists(select 1 from workspace_outbox where workspace_id=?) then ? end where id=?`,
							id,
							this.#clock.currentTimeMillisUnsafe(),
							id,
						);
					});
				} catch (error) {
					console.error("Workspace did not acknowledge account changes", id, error);
					sql.exec(
						"update workspace_route set send_failures=send_failures+1,send_at=? where id=? and send_at is not null",
						retryAt(target.failures, this.#clock.currentTimeMillisUnsafe()),
						id,
					);
				}
			})
			.finally(() => {
				if (this.#sending.get(id) === send) this.#sending.delete(id);
			});
		this.#sending.set(id, send);
		return send;
	}
}
