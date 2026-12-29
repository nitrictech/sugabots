# Upgrading existing bot histories

The [installation migrator](bot-history-upgrade.ts) applies the schema, grant backfill, history conversion and migration journal in one transaction. Run `bun run db:migrate` once, with all other writers, workers and event deliveries stopped. The server entrypoint calls the same migrator. Direct Drizzle commands apply only the schema phase and leave a pending checkpoint. Never start a server with that checkpoint present.

**Release the entire permissions stack with this conversion and its permission checks.** Earlier layers alone cannot safely serve populated installations. Keep old instances stopped during the rollout because the server identity migration renames tables and columns the old application queries.

Sharing a bot and sharing past work are separate decisions. Keep the project ID that owns the work. Never split a shared history by author, copy it into direct chats or give a bot Manager access to it by virtue of that role.

## Identify the work

Start with the schema after project roles, personal projects and Shared bot Managers. Take a consistent snapshot **before** changing any bot or project. The hidden project's `visibility` is always Private, even when every workspace member can read it.

| Stored project | Action |
| --- | --- |
| No `default_of_bot_id` | Keep the existing project, memberships and roles. Check its dependencies below. |
| Both `default_of_bot_id` and `personal_member_id` | Keep this member's direct work separate. |
| Only `default_of_bot_id` | Use the original bot and the table below. Exclude system bots. |

The database creates a placeholder even for an unused bot. Skip it only if the bot link is all it contains. Check for chats, files, runs, automations, settings, connectors, computer state and references from elsewhere. Keep uncertain cases for review.

| Original bot | Configuration | Work and audience |
| --- | --- | --- |
| Public | Remains Shared with its existing bot Managers. | Convert the history into a Private project for all current readers, including those who never posted. Later workspace members get no access. Keep this bot as default. |
| Private | Keep the restricted audience and instructions unpublished. | Convert to a Private project for current readers on the original bot member list. This requires [projects without a bot](https://linear.app/nitric/issue/SUGA-2299). |
| Personal | Stays Personal to its creator. | Set `personal_member_id` to the creator's server user ID. Never assign a project Manager. If the member left, keep access closed and automations paused. |

Keep each bot's ID, creator, model (including no model), instructions and disabled tools. Never infer ownership from a name, an email or the author of the last message. Stop for review if a Personal bot lacks a verifiable creator or two histories exist for the same member and bot. Keep both histories intact.

## Assign one project Manager

For each shared history, snapshot the readers with [`membersReachingProject`](../authorization/access.ts). Exclude revoked or departing memberships and let pending deletions settle. Use [`managesLegacyBotProject`](../proofs/facts.ts) to find **eligible existing maintainers among those readers**. A workspace role alone, a bot configuration appointment or membership in another project is insufficient.

Appoint one automatically. Prefer the eligible creator, then the Owner, then an eligible Admin (lowest user ID to break ties). When no eligible maintainer exists, the upgrade stops and reports the history for a Manager decision. All workspaces roll back together.

The earlier [Shared bot configuration migration](../../drizzle/20261217085451_bot_managers/migration.sql) stops if neither creator nor Owner qualifies. Its [missing Owner warning](migrations.ts) is independent of history assignment.

Make every other reader a Contributor. They can leave the project. A legacy Viewer must keep the same limits until [workspace roles](https://linear.app/nitric/issue/SUGA-2285) are resolved. The chosen Manager gains project administration, including adding members and bots and deleting the project. Other maintainers lose management of this work. The conversion gives no one new content, tool or computer access.

Under the workspace lock, recheck the snapshot, write the roles, clear `default_of_bot_id` and keep visibility Private. Record the upgrade as the cause, who ran it, the affected users and bots, the changes and time in the same transaction. Use a unique project address in the workspace. Keep authorship, messages, file versions and blobs, run chats, approvals, read positions and notification preferences on the same IDs. Send no invitations or retrospective notifications.

## What happens to permissions

- The migration keeps an empty placeholder for bot lookup and turn admission, as it does for newly created bots. It contains no copied work or grants. Bot history and project access remain separate.
- The original owner of Personal work remains its only reader. Account deletion cannot cascade through the project owner foreign key. A former member's automations are paused.
- Restricted bots stay unpublished. Their old placements and defaults are removed and affected schedules are paused. A Manager must choose a replacement before resuming work.
- Existing placements retain access to enabled local connectors at the original address revision and to computers the bot could already use. New placements start with neither. Members choose access for direct work. Project Managers choose access for shared work. Removing a placement removes its grants. A new address needs a fresh grant.
- An interactive call stays with its asker. A personal run stays with its member. A project run requires current project membership, chat access and permission for the action. Lasting network changes require management of the computer. Existing approval decisions remain attached to the recorded action.
- The GitHub App and its selected repositories stay with the project. A bot needs both computer access and the project's GitHub connector grant for each private fetch. The provider must clear any previous computer-wide sign-in before the computer can be used again. Bots with computer access can still read downloaded copies.
- Borrowed connections are detached without copying credentials. The upgrade records each link and holds all enabled automations in the borrowing project because helpers can use the connection. It also disables legacy cross-project GitHub trigger access and holds the affected automations. For each reconnection record below, ask the destination Manager to sign in locally, grant only the bots that need access and retarget affected triggers. Review all dependencies before explicitly resuming each paused automation. Never replay uncertain external actions.
- Pending approvals, active turns or runs, ambiguous creators, duplicate histories and unresolved management decisions block cutover. The error includes IDs. Reconcile the work first.

## Operator checks

On a restored copy, run the application migrator twice. Compare the audit records with source membership and the resource grants with the original placements. Use these read-only queries after conversion.

```sql
SELECT workspace_id, project_id, bot_id, visibility, manager_id, personal_member_id,
       reader_ids, detached_project_ids, paused_automation_ids, operator, created_at
FROM bot_history_upgrade ORDER BY workspace_id, project_id;

SELECT workspace_id, project_id, source_project_id, bot_id, connector_id,
       trigger_id, paused_automation_ids
FROM connector_reconnection ORDER BY workspace_id, project_id;

SELECT project_id, bot_id, connector_id, address_revision
FROM connector_grant ORDER BY project_id, bot_id, connector_id;

SELECT project_id, bot_id FROM project_bot WHERE computer_granted
ORDER BY project_id, bot_id;

SELECT to_regclass('public.pending_bot_history_upgrade') IS NULL AS conversion_complete;
```

## Compare access

Run `bun run test packages/core/src/database/bot-history-upgrade.test.ts packages/core/src/database/upgrade.test.ts` with a disposable test database. The [history cases](bot-history-upgrade.test.ts) apply the real conversion. The [upgrade suite](upgrade.test.ts) also checks rollback before retry, separate same-named Personal bots and a second start after grant revocation.

| Example | Before | After |
| --- | --- | --- |
| Shared report | Sam and the Owner maintain the history. Pat manages the bot only. Vi can post but cannot edit files. | Sam manages the project. The Owner and Pat can contribute. Vi can still open the report. A new Admin cannot discover the project in regular use or open the report. |
| Restricted bot in Finance | Sam can write to the bot's history. Finance has a legacy link to the bot’s connector. Neither member can manage the history. | Flag the missing Manager and preserve the history. The new runtime never honors the borrowed link. |
| Personal bot | Only Sam can read the history. | Opening a direct chat as Sam finds the original project. The Owner still cannot read it. |

## Rehearse and recover

1. Rehearse the actual upgrade and restore on an isolated copy with outbound actions disabled.
2. Have the upgrade report workspace, bot and project IDs, selected Manager, affected dependency IDs, reason and required action to the Operator. Include no chat content, instructions, credentials or personal details. Distinguish blocked conversions from preserved work awaiting publication or reconnection. Resolve blocked cases and repeat the check before cutover.
3. Stop writers, triggers and workers. Drain in-flight work or reconcile uncertain external actions. Back up the database, blobs, encryption keys and provider state together. Repeat the comparison on the frozen data. Abort on drift.
4. Before reopening access, compare exact reader IDs, roles and actions, bot placements, usable tools, computer access and run targets. Verify resource IDs, versions and ownership. Allow only the role changes above and documented suspensions. Check a second pass makes no changes.
5. On failure roll back the transaction. After commit keep traffic stopped, restore the matching snapshot and previous application together, then verify against the original comparison. If new writes were accepted, preserve them and reconcile them with the team before restoring. A database restore cannot undo external actions.
