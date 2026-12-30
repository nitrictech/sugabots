# Glossary

> **Share the bot without sharing the work you've done with it. Share the work by putting it in a project.**

This glossary describes the intended design. In the current app, a public or private bot's existing chats and files are shared with everyone who has direct access to that bot. See [current help](packages/docs/content/bots.mdx#who-can-use-a-bot) and [release copy](packages/docs/bot-privacy.md). Links to the team's architecture guides require access to that repository.

Define a term only when it has a specific meaning in Sugabots or when confusing it with another term could cause a mistake. Use these words in the product, docs, bot prompts, code and commit messages. **Banned synonyms** apply to the meaning in their row. Keep providers' and libraries' own terms for their concepts.

## Users and workspaces

On a new self-hosted server, signing up creates a **user**. Creating a workspace makes that user its first **member** and **Owner**. A user can join several workspaces or none. [Better Auth](https://better-auth.com/docs/concepts/database#core-schema) distinguishes users, accounts and sessions.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Server** | One Sugabots installation with its own users and zero or more workspaces. | instance, deployment, site |
| **User** | An identity on one server. | human, individual, person |
| **Account** | A sign-in method linked to a user, such as a password or provider login. A user can have several. | — |
| **Session** | A user's active sign-in on a client. | — |
| **Workspace** | A team's space on a server, with its own memberships, bots, projects and settings. | organization, org, tenant, account |
| **Workspace member** | A user who has joined a workspace. All four workspace roles count as members. | — |
| **Workspace membership** | The relationship between a user and a workspace. [Leaving](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/02-permissions.md#leaving-a-workspace) ends that membership and preserves the user. | seat, enrollment |
| **Invitation** | An emailed offer to join a workspace in a particular role. A Guest invitation must specify at least one project. | invite (as a noun), join link, outstanding invite |

## Roles and permissions

Each role applies only where assigned. See the [permission tables](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/02-permissions.md) for eligibility, reassignment and removal.

### Server roles

Each user has one server role, User or Operator. Neither role grants workspace access.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **User role** | The default server role. Operators are also users. Say **User role** when the distinction matters. | — |
| **Operator** | Runs the server. Sugabots staff operate hosted servers. The installation owner selects Operators on a self-hosted server. | sysadmin, host |

### Workspace roles

The Owner has all Admin permissions. Both have the ordinary abilities of the Member role.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Workspace role** | One per membership. Say **Member role** when distinguishing it from any workspace member. | access level, permission level |
| **Owner** | Every workspace has one Owner. Only the Owner can manage Admins, delete the workspace or hand over ownership to an Admin or someone with the Member role. The outgoing Owner becomes an Admin. | super admin, creator (a bot's), transfer (of ownership) |
| **Admin** | Manages workspace settings, providers, invitations and membership. | superuser, moderator, manager |
| **Member role** | Can create bots and projects, start direct chats and find and join Public projects. | user (for this role) |
| **Guest** | Planned role limited to explicitly granted projects as a Contributor. Guests can use Shared bots only there. They need promotion to become Managers. | observer, read-only member |

### Regular use and workspace administration

In regular use, the Owner and Admins see what their memberships allow. Only they can open **Workspace Settings**, where they can inspect usage, models, membership and configuration metadata across all projects and bots. They can add or remove project members, change project roles and reassign Shared bot Managers, including appointing themselves.

Administration alone reveals no chats or files. Nobody can join someone else's direct chats. Bots never act as workspace administrators. Keep personal and project controls in the regular view.

### Project roles

A **project member** is a workspace member with a role in that project. The project's bots are listed separately and hold no role. The creator starts as Manager. At least one Manager must remain.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Project Manager** | Can do everything a Contributor can, manage settings, access, bots and resources, and appoint Managers. Only Managers can delete project chats or confirm project deletion. | — |
| **Project Contributor** | Can post messages, create files and edit them. In Public projects, Contributors other than Guests can add eligible members and Shared bots. Otherwise ask a Manager. | — |

### Bot management

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Bot Manager** | Configures one published Shared bot and can appoint other Managers. The creator becomes its first Manager on publication. At least one must remain. This grants no project role or access to anyone else's private work. | — |
| **Creator** | The member who made a bot or project. Authorization follows current roles. | owner (a role), maker |

## Bots

[Setup, publication and deletion](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/10-bots-and-projects.md) describe how configuration and private work stay separate.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Bot** | An AI teammate with a name and handle. It can exist before setup and needs a model to answer. Instructions are optional. | agent, AI, assistant (except as the starter bot's name), character, persona, model |
| **Personal bot** | Only its creator can use it. It cannot join Public or Private projects. Workspace administrators can inspect metadata, disable connectors or automations and delete it. | hidden bot, secret bot |
| **Shared bot** | Published for the workspace with no separate membership list. Explain before publication that everyone who can use it can inspect its instructions. Only the creator can use or publish the draft. The Owner and Admins can delete the draft without seeing those instructions. | workspace bot, unlisted bot, invite-only bot |
| **Starter bot** | An ordinary Personal bot named Assistant for new members other than Guests. They can edit, rename, unpin or delete it. | concierge, welcome bot |
| **Deleted bot** | A label preserving the bot's name and past work. Deletion stops the bot. Chats and files remain with their original audiences. | — |
| **Handle** | A member's or Shared bot's unique `@name` in the workspace. Personal bot handles are unique per creator and cannot conflict with members, Shared bots or group mentions. | username, tag |
| **Interview** | The creator's first private chat and the primary way to set up a bot. Review suggested instructions here. | onboarding (a bot's), setup wizard |
| **Instructions** | How a bot should work. The creator reviews and approves the exact proposed text for a Personal bot or a Shared bot draft. After publication, a bot Manager approves changes. | system prompt, persona, profile |
| **Model provider** | A local or hosted service supplying models. Some need no credentials. | LLM provider, vendor, backend |
| **Subscription sign-in** | A member's model subscription, available only in their own direct chats. Public and Private projects use workspace credentials when needed. | OAuth (for this), account link |
| **System bot** | Performs background work such as compacting long chats while retaining the original messages. | internal bot, service bot, background bot |

## Projects and chats

Tell members who can see their work before they send a message or file. See [project membership](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/10-bots-and-projects.md#project-membership) and [chat rules](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/09-collaboration.md).

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Project** | A Public or Private place to work with others. It can exist without bots. Only Shared bots can be added. Only project members can read its history. | space, room, team, folder, workspace |
| **Public project** | Eligible workspace members can find its listing and description and join as Contributors. Until joining, they get no activity notifications or default sidebar entry. | — |
| **Private project** | Visible in regular use only to its members. A Manager adds members or bots. Making it Public requires confirmation of who can join and read the history. Keep memberships and roles across both changes. | — |
| **Default bot** | Answers unaddressed messages and runs untargeted automations. The first bot added becomes the default. A Manager chooses the replacement in the project's bot list. | lead bot, main bot, primary bot |
| **Chat** | When you ask a bot to start a new chat, you review and approve its first message and where it will go. A new chat started from a project stays there. | thread, topic, room, DM, conversation |
| **Direct chat** | A private chat with a Personal or Shared bot. Only you can open it. Your chats with that bot in this workspace share private files, a computer, connectors and automations. | — |
| **Project chat** | Visible to current and future project members. Its bots can read earlier messages, even those addressed only to teammates. | — |
| **Message** | Written by a member, a bot or an automation. Credit a run's opening message to the automation and its results to the bot. | post, comment |
| **Participant** | A member or bot that has posted in the chat. | member (of a chat), collaborator |
| **Mention** | An `@handle` addressing one member or bot. It grants no access. For someone outside the project, offer [permitted actions](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/09-collaboration.md#mentions-and-invitations) only. | tag, ping |
| **Group mention** | `@everyone` addresses all project members. `@here` addresses those online anywhere in the workspace. Neither alone starts a bot turn. | @all, broadcast |
| **Floor** | Which bots answer. Project bot mentions take priority, then a reply to a bot. A teammate-only mention starts no turn. Otherwise the default bot answers, if available. | routing, dispatch, turn-taking |
| **Collaboration** | A bot mentions a project bot for help. The helper replies in the same chat for the same asker or run, using its own permissions. A **hand-back** lets the first bot use the answer. | delegation, handoff, subagent, subtask |
| **Resolved** | Finished for everyone. Any project member can resolve or reopen a chat. Posting reopens it. | done, archived, closed |
| **Notification** | A notice of relevant activity, such as a mention or pending approval. Recipients depend on current access, participation and preferences. | alert, ping |
| **Read cursor** | How far a member has read. Unread counts and mentions start on joining. Posting marks earlier messages and mentions in that chat as read. | read state, seen, read receipt |

### Working across projects

In a direct chat, either kind of bot can help you find work you can read, even in projects it hasn't joined. The question and answer stay private. In a project, the bot uses only that project's work. See [what Fig can use in Finance](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/08-turn-bounds.md).

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Workspace guide** | A direct chat tool for finding bots and projects by name and description. Ask before reading personal activity, messages or approval details. | directory, overview |
| **Cross-project access** | **Read and make changes** starts at **Ask**. Override by project and action. Choices apply to one member's direct chats with one bot in one workspace. Material changes to a Shared bot require fresh consent. Say **Access to your projects** in the product. | — |
| **Sharing work** | Choose exactly what to share and where. For a project tool, the bot suggests a message and any files, and you choose **Send** or **Reject**. The project sees only the message you send as yourself, copies of its files and the reply. | — |

## Tools and approvals

Use **Allow** to proceed without prompting, **Ask** to wait for approval and **Deny** to block. Apply these choices to connector tools and cross-project access. They cannot grant authority the member lacks. See [who decides](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/07-approvals.md).

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Built-in tool** | Works without a connector. Web search and computer commands are examples. | native tool, core tool, system tool |
| **Connector tool** | Uses a configured connector, whether supplied by Sugabots or the service. | MCP tool, server tool, remote tool, shim (for a tool added by Sugabots) |
| **Tool access** | The Allow, Ask or Deny setting for a connector tool. | tool permission, tool policy |
| **Tool call** | A bot's request to use a tool. Show the source, proposed action and status. Pending and denied calls haven't run. | function call, invocation, tool part |
| **Approval** | A decision on one exact call. Check authority at decision time. A later change to the approver's role leaves that decision intact. Recheck the caller's own access before execution. | confirmation, consent, sign-off, reject, permission (what the core checks) |
| **Approver** | The asker for a member's task, including helpers. For a project automation, any project member, including a Guest. They must be allowed to perform the action. Host requests have a separate rule. | decider, reviewer |

## Project resources

Each project has its own [files, connectors and computer](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/11-project-resources.md). The member controls these for their direct chats. In Public and Private projects, Managers grant each bot access to each connector and to the computer separately. New bots start without access.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **File** | Project work kept in **Files**, including attachments. The same editing rules apply however it arrived. Anyone with file editing permission can delete it. Deleting a chat keeps files. | asset, blob (outside the blob store) |
| **File version** | One saved state, including the original upload. Ordinary links open the latest. An automation result links to the version produced. Earlier versions are read-only. | revision, snapshot |
| **Page address** | A short-lived HTML preview URL. Each viewer needs current access to the file. | sealed address, share link |
| **Live document** | The editable state of a Markdown file or deck. A pending suggestion leaves the accepted text unchanged. | live copy, collaborative document |
| **Deck** | An editable set of slides stored as HTML. Skipped slides stay editable and are omitted from presentations and PDFs. | presentation, slideshow |
| **Suggestion** | A proposed change editors can accept or undo. Bots read the accepted text. | tracked change |
| **Edit request** | A request for suggestions from the editor. Use the originating chat, including a report's run chat. If the bot that created the file is unavailable, show the default bot's name before sending. | change request |
| **Connector** | A link to a service. Choose a service from the list or enter its address. A connector works only inside its project. | connection, integration, plugin, extension, app (a GitHub App is one kind) |
| **GitHub App** | A connector installed on a GitHub account or organization. The project selects which repositories to use. | GitHub integration, GitHub bot, repo (for repository in the product) |
| **Credential** | A sign-in secret such as an API key or OAuth token. A sign-in method alone cannot identify the account owner. | token |
| **Secret** | An encrypted value that can be opened only for its stated use. | seal, sealed value, encrypted value, vault |
| **Computer** | The project's machine for commands, a desktop and temporary work. Authorized bots can read files left there. Save finished work in **Files**. | VM, container, box (a box is on a slide), environment, server (a Sugabots installation) |
| **Computer use** | A bot's permission to use that project's computer. Fetching private code also requires GitHub connector access. | sandbox access, shell access |
| **Computer sign-in** | Credentials supplied outside the computer. A shared machine must still authorize the individual bot fetching private code. | injected credentials, git credentials |
| **Desktop viewer** | Lets project members watch and control the desktop. Guests have neither permission by default. | VNC, screen share, remote view |
| **Computer lease** | Keeps a computer active during bot work or a desktop session. Reset and upgrade wait unless a Manager confirms the impact. | lock, keepalive, hold |
| **Network mode** | **Open** by default, or **Allowed hosts only**. [Network rules](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/11-project-resources.md#network-access) explain trusted, allowed and blocked hosts. | allowlist mode, firewall |
| **Allowed host** | A host explicitly permitted for a workspace or project. A **trusted host** is allowed by Sugabots by default. | whitelist, allowed domain, allowed site, default host (for a trusted host), built-in allowlist |
| **Blocked host** | A workspace restriction that overrides trusted and allowed hosts. Warn Admins when a provider cannot enforce blocks in Open mode. | blacklist, denylist, blocked domain |
| **Host request** | A request to add an allowed host for all bots using the computer. A project Manager decides, or the member for their direct chats. | network access request, allowlist request |

## Automations and usage

See [automation behavior, time zones and reporting](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/12-automations-and-usage.md). Display dates in the viewer's local time. A workspace has no general time zone.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Automation** | Repeatable project work. Any project member except a Guest can create, edit or delete it. Deletion stops outstanding work and keeps previous runs, messages and files. | workflow (the workflow engine's word), job, cron job |
| **Automation target** | A named bot or the project default. Never substitute another bot for a missing named target. | — |
| **Run** | One execution with its own chat. Any project member can start or stop one, including a Guest. | job, invocation, instance |
| **Automation feed** | A chat for results and links to runs. Replies go to the bot that produced the report. New questions go to the current target or default. | log, history, output |
| **Routine** | An automation's timetable. Show the time zone, default to the member's local zone and keep the saved zone until edited. | cron, timer, recurrence |
| **Trigger** | A webhook or GitHub event that starts a run. For relative dates use UTC unless the instructions specify a zone. State it in the report. | hook (alone), listener, event |
| **Webhook** | An address a service calls to start a run. **No authentication** requires an explicit choice after a warning. | hook (alone), callback, endpoint |
| **Webhook secret** | Verifies a caller or signature. Show a generated secret once. Automation editors can replace a saved secret but cannot retrieve it. | token, key (a connector's) |
| **Paused** | Routines and triggers stop by choice or after two consecutive failures. A manual run leaves them paused until someone who can edit chooses **Resume**. | disabled, inactive, suspended, asleep |
| **Usage** | Model requests and costs by day, bot and model. Show the viewer's time zone and let them change it for the report. | billing, credits, consumption |
| **Cost** | Per request in US dollars. **Reported** by the provider, **estimated** from rates, **covered** without a separate charge, or **unknown**. Count unknown requests and flag their exclusion from totals. | price, spend, charge, bill, estimated cost (as a blanket label), unpriced request, free request, no price |

## Architecture

See [one core, many entrypoints](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/00-architecture.md), [authorization proofs](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/03-authorization-proofs.md), [service lifetimes](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/04-tiers.md) and the [UI guide](packages/web/src/ui/COMPONENTS.md#layer-boundaries).

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Personal project** | The hidden project created on first use for one member and bot in one workspace. Nobody else can join. Say **direct chat** in the product. | home project, bot project |
| **Entrypoint** | Authenticates, decodes, calls core and encodes results. The scheduler is the entrypoint for due work. | entry point, adapter, handler, door, job runner (for the scheduler) |
| **Principal** | Who or what an operation acts for. An **authenticator** verifies the request or stored work and builds the principal. | actor, caller, user, identity, auth middleware (for an authenticator), identity provider (for an authenticator) |
| **Operation** | One action with a [contract](packages/contracts/src/operations/operation.ts) and [implementation](packages/core/src/operations/registry.ts). Its `changes` flag identifies writes. | use case, action, command, mutation, endpoint (an HTTP route), mutates (for changes), mutating (for changes) |
| **Long-running operation** | A stream or desktop session. Recheck access throughout and end it on revocation or expiry. | live query, watcher |
| **Exposure manifest** | How each operation is offered or withheld over HTTP and in the bot loop. Offering a tool grants no permission. | publication list, tool registry |
| **Service** | An Effect service that performs work. A **store** owns an **aggregate**, the rows it reads and changes together. | manager, helper (a collaboration's), DAO, util |
| **Permission** | An action a principal may perform on a resource. | scope, capability, right, privilege |
| **Reach** | The ability to read a resource's contents. A listing or administrative metadata grants no such access. | access (for this meaning) |
| **Admission** | The initial access check. Recheck before each action, after a wait or retry and before delivering results. A turn depends on the projects it reads during that turn. Delivered replies and explicitly shared messages are copies in their destination. | — |
| **Proof** | A checked fact about the exact inputs to an operation. Only a **prover** can create one. It expires when the operation ends. | standing, token, guard, witness, evidence, assertion, authorizer (for a prover) |
| **Named value** | An input given a distinct type by [`named`](packages/core/src/proofs/proof.ts) so a proof applies only to that input. | branded value (brands are a different thing) |
| **Hidden** | Refusal that conceals whether a resource exists. | — |
| **Forbidden** | Refusal of an action on a resource the principal can see. | unauthorized, 403 |
| **Tier** | A service's lifetime. Process services cannot retain request values. Pass the workspace explicitly. | scope, lifetime, level, layer |
| **Egress** | The server's outbound requests under its own network rules. A computer uses its project's network mode. | outbound, network access |

### Turns and events

See [the bot loop](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/06-bot-loop.md) for execution, retries and delivery. The [chat schema](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/09-collaboration.md#chat-storage) distinguishes normal chats, feeds, runs and system work.

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Bot loop** | The entrypoint that runs turns, calls models and invokes tools. | agent loop, agent runtime, runner, harness, executor |
| **Turn** | One bot's work on a reply. Each **step** consists of a model request and its tool calls. If the bot or its asker loses access, affected work stops and its results are withheld. | run (an automation's), job, generation, response |
| **Asker** | The member whose task a bot and its helpers are handling. | requester, initiator, user |
| **Turn bounds** | What a bot can use during one turn. An automation in a personal project needs its own cross-project grant. | scope, sandbox, context |
| **Queued message** | A message the asker keeps private until the current reply finishes. Queued messages are posted in order, each starting its own turn. | |
| **Steer** | A message the asker explicitly chooses to redirect a running turn at the next step and withdraw pending approval. | nudge, inject, follow-up |
| **Interrupt** | Stop a reply or run and withdraw pending approvals. Any project member can stop project work. Only the asker can redirect it. | cancel, abort, halt, kill |
| **Thinking** | Extra text a provider returns for display with a reply. The same audience can read both. | reasoning (except in a model provider's API), chain of thought, thoughts |
| **Lane** | A key that admits one workflow at a time. | queue, mutex, slot |
| **Checkpoint** | Stored progress for resuming work. Never retain authorization proofs. | snapshot, save state |
| **Execution fence** | A check inside a write transaction that the executing turn is still active and current. | guard (for a turn's writes) |
| **Event** | A change sent to authorized clients. Durable events use the outbox. Live reply fragments and typing are ephemeral. | update, change, signal, broadcast |
| **Event stream** | Server-sent events for a workspace, chat or signed-in user, filtered by current access. | event bus (in the product), realtime, websocket |
| **Token stream** | Live reply fragments grouped into temporary events. Store the completed text of each step. | streaming, live typing |
| **Write/delete tool call** | A call that may change an external system. Never automatically retry a possible change. Ask the member to check its outcome. | mutating tool call, side effect, destructive call |
| **Retry** | A failed turn starting again automatically within limits. An interrupted turn never retries. | rerun, restart |
| **Long tool result** | Raw output stored for a bot to read in parts. Delete it with the chat. A saved report is a file. | overflow, spill file, truncated output |
| **Model request** | One request to a model provider, counted once even if its turn is interrupted. | model call, completion, inference |
| **Ledger** | Records model requests for Usage. Charge a turn to its bot, and compaction and model tests to system work. | log, meter |

## Errors

See [safe messages and diagnostics](https://github.com/nitrictech/sugabots-architecture-docs/blob/main/05-errors.md) and the [error types](packages/errors/src/index.ts).

| Term | Meaning | Banned synonyms |
|---|---|---|
| **Error** | An expected failure represented by a tagged `DomainError`. A **refusal** is an expected denial of access or permission. | failure, exception, problem |
| **Defect** | An unexpected failure. Give users a fixed explanation and a reference ID for the protected log entry. | crash, panic, internal error, unknown error |
| **Reference ID** | An identifier that lets an Operator locate the log for a defect. | error id, trace id, incident number |
| **User message** | Safe text for members and bots explaining what happened and how to proceed. | error text, display message, copy |
| **Log message** | Diagnostic information for Operators. Exclude credentials and unnecessary personal data. | debug message, details |
| **Upstream error** | A failure from a provider or connector. Translate it into safe user text. | provider error, third-party error |
| **Public error** | The safe fields returned by core, including the user message and retry guidance. | API error, wire error |

## Retired terms

| Term | Context | Now |
|---|---|---|
| **Pod**, **channel** | Shared work | Project |
| **Personal pod** | Private work | Direct chats with a bot |
| **Pod chat** | In a project | Project chat |
| **Bot channel** | Work with a bot | Direct chat or project chat, depending on the audience |
| **Crew** | Bots together | A project's bots |
| **Main chat**, **main thread** | Special project chat | Chat |
| **Task** | A chat with one bot | Chat |
| **Schedule** | An automation's timetable | Routine |
| **Routine** | Work done automatically | Automation |
| **Artifact**, **document** | A saved item | File. Use document for its contents. |
| **Sandbox** | Computing resource | Computer |
| **Agent** | AI teammate | Bot |
| **Summary**, **bot summary**, **Summariser**, **Scribe** | Background chat processing | Compacted history or the system bot that produces it |
| **Inbox** | Activity needing attention | Workspace guide |
| **Direct message** | Private member messaging | No equivalent. A direct chat is with a bot. |
| **Personal Assistant** | Special bot type | Starter bot, an ordinary Personal bot |
| **Archive** | Finish a chat | Mark resolved |
| **Collaboration chat** | Helper's work | Collaboration in the original chat |

## Kept names

Use [US spelling](CONTRIBUTING.md#spelling) for new identifiers. Preserve existing API names and stored values.

| Name | Where | Why it is kept |
|---|---|---|
| `member` in `/me`, `member:` stream prefix | [Session response](packages/contracts/src/me.ts) and [event streams](packages/contracts/src/events.ts) | Existing clients and saved events use these names for a server user, even before they join a workspace. |
| `LeadsProjects`, `botCanNoLongerLeadProject` | [Project errors](packages/contracts/src/errors/projects.ts) and [approvals](packages/contracts/src/errors/approvals.ts) | Existing clients and saved approvals recognize these identifiers. |
| `leadBotId`, `lead_bot_id`, `project_lead_bot_idx` | [API](packages/contracts/src/projects.ts) and [database](packages/core/src/workspaces/sql.ts) | Existing clients and rows use these names for the default bot. |
| `off` | [Connector access](packages/contracts/src/connectors.ts) | Stored and API value for **Deny**. |
| `@personal-assistant` and numbered variants | [Reserved handles](packages/core/src/workspaces/bots/bot-store.ts) | Keep existing links and mentions valid. |
| Old schema names | Migrations and upgrade tests | Read and upgrade existing installations. |
| `sugabots-sandbox` | Published computer image and E2B template | Keep existing registry and provider references valid. |
| `PROVIDER_AUTHORITY=sandbox-provider` | Desktop script | Identify the certificate in saved browser profiles. |
| `resume` | Turn workflow payload | Resume a stored hand-back after an upgrade. |
| `/workspace/threads`, `/workspace/agents` | Computer upgrade | Locate existing work. |
| `legacy-facilitation` | Model request ledger | Include past system usage. |
| `/api/connections/oauth/callback` | Connector sign-in | Registered callback URL. |
| Previous webhook and GitHub App URLs | [HTTP routes](packages/server/src/http/renamed-paths.ts) | External services still call them. |
| `/activity/…`, `threadPage` | Notification links | Open the original chat, message or run. |
| Old help URLs and vocabulary | [Redirects](packages/website/src/renamed-docs.ts) and [upgrade notes](packages/docs/content/upgrading-to-projects.mdx) | Keep links working and let Operators identify what changes on upgrade. |
