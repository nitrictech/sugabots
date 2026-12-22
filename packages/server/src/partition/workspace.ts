import type { DurableObjectStorage } from "@cloudflare/workers-types";
import { streamEvent, userStream } from "@sugabots/contracts";
import type { EventOutbox } from "@sugabots/core/database/events/outbox";
import { Clock, Effect } from "effect";
import type { Placement } from "../index.ts";
import { appendEvent, applyProfile, type Profile } from "./identity.ts";
import type { Change } from "./listing.ts";
import { batchSize, retryAt } from "./protocol.ts";

export type Control = { seq: number; memberId: string } & (
	| { sessionId: string }
	| { profile: Profile }
);

interface Directory {
	reserveSlug(workspaceId: string, slug: string): Promise<boolean>;
	sessionExpiry(memberId: string, sessionId: string): Promise<number | undefined>;
	receive(workspaceId: string, changes: Change[]): Promise<number>;
}

const batchesPerPass = 4;

export class WorkspaceState {
	readonly id: string;
	readonly #clock = Effect.runSync(Clock.Clock);
	readonly #storage: DurableObjectStorage;
	readonly #directory: () => Directory;
	#publishing = Promise.resolve();

	constructor(id: string, storage: DurableObjectStorage, directory: () => Directory) {
		this.id = id;
		this.#storage = storage;
		this.#directory = directory;
	}

	placement(memberEvents: () => void): Placement {
		return {
			workspaceId: this.id,
			host: {
				kind: "workspace",
				reserveSlug: (slug) => this.#directory().reserveSlug(this.id, slug),
			},
			authority: {
				expiryOf: async (principal) => {
					const expires = await this.#directory().sessionExpiry(
						principal.userId,
						principal.session,
					);
					return expires === undefined ? undefined : new Date(expires);
				},
			},
			memberEvents,
		};
	}

	get installed() {
		return (
			this.#storage.sql
				.exec<{ installed: number }>("select installed from workspace_state where id=1")
				.one().installed === 1
		);
	}

	/** A request can arrive with a profile newer than the queue or older
	 * than a rename. Never copy a stranger's profile on a guessed address.
	 */
	admit(profile: Profile): EventOutbox.CommittedEvent[] {
		const sql = this.#storage.sql;
		const revision = sql
			.exec<{ revision: number }>(
				"select revision from local_profile where user_id=?",
				profile.user.id,
			)
			.toArray()[0]?.revision;
		if (revision !== undefined && revision >= profile.revision) return [];
		if (
			!sql
				.exec(
					`select 1 from membership where user_id=? and leaving=0
			union all select 1 from invitation where email=? and status='pending' and expires_at>? limit 1`,
					profile.user.id,
					profile.user.email.toLowerCase(),
					this.#clock.currentTimeMillisUnsafe(),
				)
				.toArray().length
		)
			return [];
		return this.#storage.transactionSync(() => applyProfile(sql, this.id, profile));
	}

	receive(controls: Control[]) {
		const sql = this.#storage.sql;
		return this.#storage.transactionSync(() => {
			const events: EventOutbox.CommittedEvent[] = [];
			let { through } = sql
				.exec<{ through: number }>("select through from workspace_state where id=1")
				.one();
			for (const item of controls) {
				// Directory sequence numbers are shared across all workspaces.
				if (item.seq <= through) continue;
				if ("sessionId" in item) {
					events.push(
						appendEvent(
							sql,
							userStream(item.memberId),
							streamEvent("session.ended", { sessionId: item.sessionId }),
						),
					);
				} else if (
					sql
						.exec("select 1 from membership where user_id=? and leaving=0", item.memberId)
						.toArray().length
				) {
					events.push(...applyProfile(sql, this.id, item.profile));
				}
				through = item.seq;
			}
			sql.exec("update workspace_state set through=? where id=1", through);
			return { events, through };
		});
	}

	get nextDelivery() {
		return (
			this.#storage.sql
				.exec<{ at: number }>(`select retry_at as "at" from workspace_state
			where id=1 and exists(select 1 from directory_outbox)`)
				.toArray()[0]?.at ?? null
		);
	}

	/** Deleting a workspace queues external cleanup. The directory must
	 * acknowledge deletion, and all these queues must drain, before its
	 * database can be reclaimed. */
	get disposable() {
		return (
			this.#storage.sql
				.exec(`select 1 from workspace_state
			where installed=1 and not exists(select 1 from workspace)
			and not exists(select 1 from directory_outbox)
			and not exists(select 1 from blob_deletion)
			and not exists(select 1 from github_uninstall)
			and not exists(select 1 from computer_destruction)
			and not exists(select 1 from workflow_execution where state='running')`)
				.toArray().length === 1
		);
	}

	/** Serialize batches through the last record already committed at call
	 * time. A burst that needs more work continues on a near alarm. */
	flush(requireAcknowledgment = false) {
		const sql = this.#storage.sql;
		const { last } = sql
			.exec<{ last: number | null }>("select max(seq) as last from directory_outbox")
			.one();
		if (last === null) return Promise.resolve();
		const send = this.#publishing.then(async () => {
			const { failures, next } = sql
				.exec<{ failures: number; next: number }>(
					"select send_failures as failures,retry_at as next from workspace_state where id=1",
				)
				.one();
			if (next > this.#clock.currentTimeMillisUnsafe() && !requireAcknowledgment) return;
			try {
				for (let offset = 0; offset < batchesPerPass; offset++) {
					const rows = sql
						.exec<Change>(
							"select seq,kind,id,data from directory_outbox where seq<=? order by seq limit ?",
							last,
							batchSize,
						)
						.toArray();
					if (!rows.length) return;
					const through = await this.#directory().receive(this.id, rows);
					if (through !== rows.at(-1)?.seq) throw new Error("Directory did not accept the batch");
					sql.exec("delete from directory_outbox where seq<=?", through);
					if (failures && !offset)
						sql.exec("update workspace_state set send_failures=0,retry_at=0 where id=1");
					if (through >= last) return;
				}
				if (requireAcknowledgment) throw new Error("Workspace still has changes to deliver");
			} catch (error) {
				sql.exec(
					"update workspace_state set send_failures=send_failures+1,retry_at=? where id=1",
					retryAt(failures, this.#clock.currentTimeMillisUnsafe()),
				);
				throw error;
			}
		});
		this.#publishing = send.catch(() => {});
		return send;
	}
}
