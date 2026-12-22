import { BOT_HANDLE_MAX_LENGTH, RESERVED_GROUP_HANDLES } from "@sugabots/contracts";
import { sql } from "drizzle-orm";

/** SQL literals for the fixed group names in the contract. */
export const RESERVED_HANDLES_SQL = RESERVED_GROUP_HANDLES.map((handle) => `'${handle}'`).join(
	", ",
);

export function memberHandleBase(base: string) {
	return /^personal-assistant(-\d+)?$/.test(base) ? "personal-assistant-member" : base;
}

/**
 * The first available spelling in a workspace, including the initial backfill.
 * Check both tables in the statement that claims the handle. A Personal bot
 * need only avoid its creator's other Personal bots and workspace-wide names.
 */
export const AVAILABLE_HANDLE = `
	candidates(number, handle) as (
		select 1, base from requested
		union all
		select number + 1, rtrim(substr(base, 1, ${BOT_HANDLE_MAX_LENGTH - 1} - length(number + 1)), '-') || '-' || (number + 1)
		from candidates, requested
	)
	select c.handle from candidates c cross join requested r
	where c.handle not in (${RESERVED_HANDLES_SQL})
		and not exists (select 1 from member_handle m where m.workspace_id = r.space and m.handle = c.handle)
		and not exists (select 1 from bot b where b.workspace_id = r.space and b.handle = c.handle
			and not b.deleted and b.system_bot_key is null
			and (r.creator is null or b.visibility <> 'personal' or b.created_by_id = r.creator))
	limit 1`;

export function availableHandle(workspaceId: string, base: string, personalCreator?: string) {
	return sql<string>`(with recursive requested(space, base, creator) as (
		values (${workspaceId}, ${base}, ${personalCreator ?? null})
	), ${sql.raw(AVAILABLE_HANDLE)})`;
}
