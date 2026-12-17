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

The database creates a placeholder even for an unused bot. Skip it only if the bot link is all it contains. Check for chats, files, runs, automations, settings, connectors, computer state and references from elsewhere. Keep uncertain cases for review. Retire empty placeholders and the creation trigger only once callers no longer require them.

| Original bot | Configuration | Work and audience |
| --- | --- | --- |
| Public | Remains Shared with its existing bot Managers. | Convert the history into a Private project for all current readers, including those who never posted. Later workspace members get no access. Keep this bot as default. |
| Private | Keep the restricted audience and instructions unpublished. | Convert to a Private project for current readers on the original bot member list. Keep the bot unavailable in projects pending publication. |
| Personal | Stays Personal to its creator. | Set `personal_member_id` to the creator's server user ID. Never assign a project Manager. If the member left, keep access closed and automations paused. |

Keep each bot's ID, creator, model (including no model), instructions and disabled tools. Never infer ownership from a name, an email or the last person to send a message. Stop for review if a Personal bot lacks a verifiable creator or the member and bot already have another personal project. Keep both histories intact.

## Assign one project Manager

For each shared history, snapshot the readers with [`membersReachingProject`](../authorization/access.ts). Exclude revoked or departing memberships and let pending deletions settle. Use [`managesLegacyBotProject`](../proofs/facts.ts) to find **eligible existing maintainers among those readers**. A workspace role alone, a bot configuration appointment or membership in another project is insufficient.

Appoint one automatically. Prefer the eligible creator, then the Owner, then an eligible Admin (lowest user ID to break ties). Only a history without an eligible maintainer needs a Manager decision. Keep it unchanged and flag it.

The earlier [Shared bot configuration migration](../../drizzle/20261217085451_bot_managers/migration.sql) separately appoints the eligible creator or the workspace Owner. It stops if neither qualifies. The Operator still needs to review workspaces without an eligible Owner.

Make every other reader a Contributor under their current workspace restrictions. A legacy Viewer must keep the same limits until [workspace roles](https://linear.app/nitric/issue/SUGA-2285) are resolved. The chosen Manager gains project administration, including adding members and bots and deleting the project. Other maintainers lose management of this work. Record these changes explicitly. The conversion gives no one new content, tool or computer access.

In one transaction, recheck the snapshot, write the roles and access records, clear `default_of_bot_id` and keep visibility Private. Use a unique project address in the workspace. Keep authorship, messages, file versions and blobs, run chats, approvals, read positions and notification preferences on the same IDs. Send no invitations or retrospective notifications.

## Check dependencies before enabling work

- **Restricted bots.** List every existing project placement, default and automation target. Preserve the project and its data. Leave the bot unavailable, with no automatic replacement. If it was the default, leave that choice open for a project Manager. This requires [projects without a bot](https://linear.app/nitric/issue/SUGA-2299) before detaching a required default. A maintainer already authorized to edit the restricted bot must review the exact instructions and who will see them before explicitly publishing. Publication alone grants no project access or tools.
- **Connectors.** Keep credentials, revisions, enabled state and each tool's Allow, Ask or Deny setting with the owning project. Inventory `project_bot_connector` links by source, borrowing project and bot before removing them. End cross-project use. Never copy a sign-in or turn a disabled or stale link into a grant. Show affected Managers where a local connection is needed.
- **Computers.** Keep the provider instance, working files, network rules and disabled access with the same project. Preserve only existing effective bot access to each [connector](https://linear.app/nitric/issue/SUGA-2304) and [computer](https://linear.app/nitric/issue/SUGA-2305). Adding another bot must grant neither. Do not enable the converted project until these limits can be enforced.
- **Automations.** Keep schedules, triggers, history and the effective target. Keep paused work paused. Hold runs that require an unavailable bot, credential or permission and report the reason. Recheck queued work and pending approvals before resuming. Never replay an action that may already have happened.

## Compare access

Run the [fixtures](bot-history-upgrade.test.ts) with `bun run test packages/core/src/database/bot-history-upgrade.test.ts` and a configured test database. They exercise the current permissions on sample records. The upgrade must produce the same outcomes from the original records.

| Example | Before | After |
| --- | --- | --- |
| Shared report | Sam and the Owner maintain the history. Pat manages the bot only. Vi can read. | Sam manages the project. The Owner and Pat can contribute. Vi still only reads. A new Admin cannot read it. The same run links to the same report and computer. |
| Restricted bot in Finance | Sam can write to the bot's history. Lee manages Finance and can ask the bot to use its connector there. Neither can manage the history. | Flag the missing Manager. Keep both audiences. Removing the borrowed connection ends access from Finance. |
| Personal bot | Only Sam can read the history. | Opening a direct chat as Sam finds the original project. The Owner still cannot read it. |

## Rehearse and recover

1. Rehearse the actual upgrade and restore on an isolated copy with outbound actions disabled.
2. Have the upgrade report workspace, bot and project IDs, selected Manager, affected dependency IDs, reason and required action to the Operator. Include no chat content, instructions, credentials or personal details. Distinguish blocked conversions from preserved work awaiting publication or reconnection. Resolve blocked cases and rerun before cutover.
3. Stop writers, triggers and workers. Drain in-flight work or reconcile uncertain external actions. Back up the database, blobs, encryption keys and provider state together. Repeat the comparison on the frozen data. Abort on drift.
4. Before reopening access, compare exact reader IDs, roles and actions, bot placements, usable tools, computer access and run targets. Verify resource IDs, versions and ownership. Allow only the role changes above and documented suspensions. Check a second pass makes no changes.
5. On failure roll back the transaction. After commit keep traffic stopped, restore the matching snapshot and previous application together, then verify against the original comparison. If new writes were accepted, preserve them and reconcile them with the team before restoring. A database restore cannot undo external actions.
