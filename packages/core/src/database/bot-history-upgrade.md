# Upgrading existing bot histories

Review this [proposed mapping](https://linear.app/nitric/issue/SUGA-2293) against the [upgrade rules](https://github.com/nitrictech/sugabots-architecture-docs/blob/63b444fa04285c93ecba0d5c8f0151ad572f3ff2/10-bots-and-projects.md#upgrading-existing-work) before [implementing it](https://linear.app/nitric/issue/SUGA-2303). The fixtures use disposable test data. This change runs no upgrade.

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

Appoint one automatically. Prefer the eligible creator, then the Owner, then an eligible Admin (lowest user ID to break ties). Only a history without an eligible maintainer needs a Manager decision. Keep it unchanged and flag it.

The earlier [Shared bot configuration migration](../../drizzle/20261217085451_bot_managers/migration.sql) stops if neither creator nor Owner qualifies. Its [missing Owner warning](migrations.ts) is independent of history assignment.

Make every other reader a Contributor. They can leave the project. A legacy Viewer must keep the same limits until [workspace roles](https://linear.app/nitric/issue/SUGA-2285) are resolved. The chosen Manager gains project administration, including adding members and bots and deleting the project. Other maintainers lose management of this work. The conversion gives no one new content, tool or computer access.

Under the workspace lock, recheck the snapshot, write the roles, clear `default_of_bot_id` and keep visibility Private. Record the upgrade as the cause, who ran it, the affected users and bots, the changes and time in the same transaction. Use a unique project address in the workspace. Keep authorship, messages, file versions and blobs, run chats, approvals, read positions and notification preferences on the same IDs. Send no invitations or retrospective notifications.

## Check dependencies before conversion

After conversion [`defaultProjectOf`](../workspaces/projects/project-reads.ts) can no longer find the project. Replace dependent lookups before converting any history or retiring the placeholder trigger and empty rows.

- [Bot deletion](https://linear.app/nitric/issue/SUGA-2296) must preserve direct work and past runs. Remove the [old Assistant](https://linear.app/nitric/issue/SUGA-2295) cleanup and cascading deletes that would erase private work on departure. Only the same user can regain access on rejoining with an eligible role. Resolve the [cascade on `personal_member_id`](../workspaces/sql.ts) before converting Personal histories. Deleting the server user would otherwise erase work that currently survives with no creator.
- [Run approvals](../proofs/approvers.ts) depend on the old project even in other projects using the bot. Compare eligible approvers across placements, switch to [project and asker permissions](https://linear.app/nitric/issue/SUGA-2308) and hold work without an eligible approver. Keep decisions for the exact approved actions and recheck the caller's access.
- **Restricted bots.** The bot is always its own hidden project's default. Remove both its `lead_bot_id` and `project_bot` placement there. Check every other placement, default and automation target too. Preserve project data, detach the unpublished bot and leave any missing default for a project Manager to choose. Never substitute another bot. A maintainer authorized to edit the restricted bot must review the exact instructions and audience before explicitly publishing. Publication grants no project access or tools.
- **Connectors.** Keep credentials, revisions, enabled state and each tool's Allow, Ask or Deny setting with the owning project. Inventory `project_bot_connector` links by source, borrowing project and bot before removing them. End cross-project use. Never copy a sign-in or turn a disabled or stale link into a grant. Show affected Managers where a local connection is needed.
- **Computers.** Keep the provider instance, working files, network rules and disabled access with the same project. Preserve only existing effective bot access to each [connector](https://linear.app/nitric/issue/SUGA-2304) and [computer](https://linear.app/nitric/issue/SUGA-2305). Adding another bot must grant neither. Do not enable the converted project until these limits can be enforced.
- **GitHub events.** [Migrated triggers](../chats/automations/connector-events.ts) can cross projects independently of borrowed connectors. Check both `automation_trigger.migrated_github_connector_id` and `settings.connectorId`. Compare the sources that can start each run, including [two Personal bots with the same creator](upgrade.test.ts). Hold cross-project deliveries pending a local connection.
- **Automations.** Keep schedules, triggers, webhook authentication and secret restrictions, history and the effective target. Keep paused work paused. Hold runs that require an unavailable bot, credential or permission and report the reason. Recheck queued work and pending approvals before resuming. Never replay an action that may already have happened.

## Compare access

Run the [fixtures](bot-history-upgrade.test.ts) with `bun run test packages/core/src/database/bot-history-upgrade.test.ts` and a configured test database. They exercise current permissions on sample records. Replace the sample edits with the actual upgrade in SUGA-2303. Reuse the [existing upgrade cases](upgrade.test.ts) for versioned files, computers and GitHub events.

| Example | Before | After |
| --- | --- | --- |
| Shared report | Sam and the Owner maintain the history. Pat manages the bot only. Vi can post but cannot edit files. | Sam manages the project. The Owner and Pat can contribute. Vi can still open the report. A new Admin cannot discover the project in regular use or open the report. |
| Restricted bot in Finance | Sam can write to the bot's history. The bot can find its connector when working for Lee in Finance. Neither member can manage the history. | Flag the missing Manager and preserve the history. Removing the borrowed connection separately makes the connector unavailable in Finance. |
| Personal bot | Only Sam can read the history. | Opening a direct chat as Sam finds the original project. The Owner still cannot read it. |

## Rehearse and recover

1. Rehearse the actual upgrade and restore on an isolated copy with outbound actions disabled.
2. Have the upgrade report workspace, bot and project IDs, selected Manager, affected dependency IDs, reason and required action to the Operator. Include no chat content, instructions, credentials or personal details. Distinguish blocked conversions from preserved work awaiting publication or reconnection. Resolve blocked cases and repeat the check before cutover.
3. Stop writers, triggers and workers. Drain in-flight work or reconcile uncertain external actions. Back up the database, blobs, encryption keys and provider state together. Repeat the comparison on the frozen data. Abort on drift.
4. Before reopening access, compare exact reader IDs, roles and actions, bot placements, usable tools, computer access and run targets. Verify resource IDs, versions and ownership. Allow only the role changes above and documented suspensions. Check a second pass makes no changes.
5. On failure roll back the transaction. After commit keep traffic stopped, restore the matching snapshot and previous application together, then verify against the original comparison. If new writes were accepted, preserve them and reconcile them with the team before restoring. A database restore cannot undo external actions.
