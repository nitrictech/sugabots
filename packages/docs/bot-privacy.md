# Sharing a bot and sharing work

*Draft for the private chat release. Today's bot chats can have a shared audience. Wait until each member's direct chats, files and tools are isolated and existing shared work is clearly labeled. Release each prompt with the behavior it describes.*

*Text in italics is for the release team. Substitute the actual names of members, bots, projects and files in the examples.*

*Jump to [app prompts](#app), [help articles](#docs) or [website copy](#website). Use the [glossary](../../GLOSSARY.md) for role names and permissions. Keep Guest wording out of the first release.*

## App

*Start from [New bot](../web/src/shell/NewBot.tsx). Keep the audience label visible throughout setup and in the chat composer.*

### Starting a bot

**Who will use this bot?**

- **Personal** · Only you can use it.
- **Shared** · Your workspace can use it once you publish it.

**Start setup chat**

### Inviting a workspace member

**Invite Sam to Acme**

**Member** · Sam can create bots and projects, use Shared bots and join Public projects.

**Admin** · Sam can also manage workspace settings and membership, review usage and assign project and bot Managers.

*Only the Owner can offer Admin. When Guest invitations become available, require at least one project.*

**Guest** · Sam can work in the projects you choose. Sam can use their bots only inside those projects.

**Choose projects** · **Send invitation**

### Reviewing a Private project in Workspace Settings

**Finance** · **Private**

You can review usage and manage access here. To read chats or files, you need to join the project.

**Manage members**

*Show the effect before an Admin appoints themselves Manager.*

**Join Finance as a Manager?**

You'll be able to read earlier chats, open files and change who has access. Your membership change will be recorded.

**Cancel** · **Join as Manager**

### Removing the last Manager from the workspace

**Choose new Managers before removing Sam**

Sam is the only Manager of the Finance project and the Fig bot. Choose a Manager for each. The changes will take effect together when you remove Sam.

**Finance** · **Choose project Manager**

**Fig** · **Choose bot Manager**

Sam will lose access to this workspace. Sam's private work will stay private and their automations will pause.

**Cancel** · **Reassign and remove Sam**

### Leaving a workspace

**Leave Acme?**

You'll lose access to this workspace. If you rejoin as the same user with a role that allows direct chats, you'll get your private chats and files back. Your private automations will stay paused until you resume them.

**Cancel** · **Leave Acme**

### Connecting a personal model subscription

**Use your subscription in direct chats**

Only you can use this subscription. When a project needs a model sign-in, it uses the workspace's credentials.

### In the setup chat

**Only you**

What would you like me to do? Tell me about a task you often work on. I'll suggest instructions for you to review.

### Before publishing a Shared bot

**Share the bot without sharing the work you've done with it. Share the work by putting it in a project.**

Everyone who can use this bot can read the instructions below. Check for private details before publishing. Your setup chat, files and connectors stay private.

*Show the full proposed instructions above the actions.*

**Keep editing** · **Approve and publish**

### Updating a Shared bot in a Manager's direct chat

**Update Fig's instructions?**

Everyone who uses Fig will be able to read these instructions. Your chat stays private.

*Show the proposed changes and let the Manager read the full text before approving.*

**Keep editing** · **Approve update**

### Beside the message box

| Where you're working | Audience |
|---|---|
| Direct chat | **Only you** · Other members can't see this chat, even if they use the same bot. |
| Private project | **Finance** · Current and future project members can read this chat. |
| Public project | **Marketing** · Anyone who can join this project can read its history once they join. |

*Keep the audience visible when someone attaches a file.*

*When a project message mentions only teammates and isn't a reply to a bot, show this beside the message box.*

**No bot will reply.** The project's bots can still read this message later.

### Starting another direct chat with the same bot

**New chat with Fig**

You'll start with a fresh message history. Your private files, computer, connectors and automations are still available in your chats with Fig in this workspace.

### Joining a Public project

**Join Marketing**

You'll join as a Contributor. You can read earlier chats, open files and post messages. Only new activity will count as unread.

**Cancel** · **Join project**

### Mentioning someone outside a project

**You mentioned @sam, who isn't in Marketing.**

*Show only actions the sender can take. Offer “Let them know” only if Sam can already find Marketing. For a bot, offer only the options to add it, ask a Manager or dismiss.*

- **Add to Marketing** · Sam will be able to read earlier chats and files.
- **Ask a Manager** · Send a request to Marketing's Managers. Sam won't receive your message.
- **Let them know** · Send Sam a link to the project listing. Your message stays in the project.
- **Dismiss**

### Group mentions

*Use these descriptions once Sugabots can tell who's online. Today both @here and @channel address the whole project.*

- **@everyone** · All project members
- **@here** · Project members active anywhere in this workspace

### Starting a project chat with a bot that hasn't been added

**Scout isn't in Finance.**

To start this chat in Finance, Scout needs to be added first. Adding Scout lets it read the project's chat history.

*Show the action the member can take alongside Cancel.*

**Add Scout to Finance** · **Ask a Manager**

### Working across projects in a direct chat

**What can Fig do in your projects?**

In a direct chat, Fig can help you find what you can see, even in projects you haven't added Fig to. This doesn't give Fig access to their connectors or computers.

These settings apply to all your direct chats with Fig in this workspace. Fig can only do things you can do yourself in the regular workspace view. Other members, bots and automations get no access from your choices.

**Read and make changes** · **Ask**

- **Allow** · Fig can read and make changes without asking.
- **Ask** · Fig asks before reading or making changes.
- **Deny** · Fig can't read project contents or make changes.

**Customize** · Choose different settings by project or action.

*Example after the member customizes Finance.*

**Finance**

- **Read** · **Allow**
- **Make changes** · **Ask**

Fig can read Finance without asking. You'll review changes before Fig makes them. Other projects still use your default.

### Asking to read another project's files

**Let Fig read the launch budget in Finance?**

Fig can use this file to answer you in this chat. This permission covers reading it once. It doesn't let Fig change the file or share it elsewhere.

**Don't allow** · **Allow once**

### Asking to change another project's file

**Let Fig update the launch budget in Finance?**

Members of Finance will see the changes below.

*Show the proposed edits before asking for approval.*

**Cancel** · **Update budget**

### When a Shared bot changes

**Fig's instructions have changed.**

Review the new instructions before giving Fig access to Finance again.

*Name the change that requires fresh approval. If the model changed, show the new model instead.*

### Access changed during a request

**Fig stopped because your access changed.**

Fig can't continue this task or show the result with your current permissions. If you still need access, ask a project Manager.

### Showing a tool call

*Use the action and source from the request. These are three possible states of a GitHub request.*

- **Waiting for approval** · Fig wants to create an issue in GitHub.
- **Denied** · Fig didn't create the issue in GitHub.
- **Completed** · Fig created the issue in GitHub.

### Stopping a reply

**Stop Fig's reply?**

Fig will stop working on Sam's request. Pending approvals will be withdrawn. Actions already sent can't be undone.

**Keep working** · **Stop reply**

### When an external action might have succeeded

**Check whether the email was sent**

Fig didn't receive a delivery confirmation. Check your sent mail before trying again. Fig won't send the email a second time.

### Granting computer access

**Which bots can use the Finance computer?**

These bots can read files left on the computer by other bots, including private code downloaded from GitHub. To fetch more code, a bot also needs access to the GitHub connector.

**Save changes**

### Opening the project desktop

**Finance desktop**

Project Managers and Contributors can see this desktop and use its keyboard and mouse. Keep personal accounts and private work off this computer.

*When Guests are available, add “Guests can't view or control the desktop by default.”*

### Resetting a project computer

**Reset the Finance computer?**

This clears working files and programs installed on the computer. Anything saved in **Files** stays available.

**Cancel** · **Reset computer**

*For a later release, wait by default when a bot or member is using the computer. Show the override only to project Managers. List the affected members and bots.*

**The Finance computer is in use**

Resetting now will disconnect Sam, interrupt Fig and erase working files and installed programs. Files saved in **Files** will stay available.

**Wait** · **Reset now**

*For an upgrade, use this warning instead.*

Upgrading now will disconnect Sam and interrupt Fig. Open tabs and programs will close. Unsaved changes and programs installed outside the work folder may be lost.

**Wait** · **Upgrade now**

### Allowing a website for a project computer

**Let the Finance computer connect to reports.example.com?**

Every bot allowed to use this computer will be able to connect to reports.example.com. The setting stays in effect if the computer is replaced.

**Deny** · **Allow for Finance**

### Setting up a computer provider in Workspace Settings

**Which websites can computers visit?**

- **Open** · Default. Computers can connect to any site except those your provider blocks for this workspace.
- **Allowed hosts only** · Computers can connect to sites Sugabots trusts by default and those allowed by the workspace or project. Your blocked list takes priority.

*If the provider can't enforce blocks in Open mode, show this warning beside the setting.*

**Your blocked hosts won't apply in Open mode.**

This provider can't block individual hosts in Open mode. Computers can connect to sites on your blocked list. The list is saved and applies again if you switch to **Allowed hosts only**.

### Deleting a project

*Show only to project Managers.*

**Delete Finance?**

This permanently deletes the project's chats, files and versions, automations and their runs, connectors and computer. The bots stay in the workspace. Your direct chats stay private and available.

**Cancel** · **Delete Finance**

### Deleting a project chat

**Delete this chat?**

This deletes the messages for everyone in Finance. All files, including attachments, will stay in **Files** with their version history.

**Cancel** · **Delete chat**

### Past replies from a deleted bot

**Fig** · Deleted bot

### Opening a direct chat after a bot is deleted

**Fig has been deleted.**

Your chats, files and settings are still here and private to you. Fig can no longer reply or run automations. No other bot gets access to your work.

### Deleting a bot

**Delete Fig?**

Fig will stop answering and running automations. Everyone keeps their own private chats and files. Fig's messages will stay in project chats, marked **Deleted bot**.

**Cancel** · **Delete Fig**

### Deleting a project file

**Delete Launch plan from Finance?**

This removes the file and all its versions for everyone in Finance, including the original upload.

**Cancel** · **Delete file**

### Before sharing work from a direct chat

**Share the launch summary with Marketing?**

Current and future members of Marketing can read this summary. The rest of your chat and the source file stay private.

*Show the exact summary that will be shared.*

**Cancel** · **Share with Marketing**

### Adding a connector

**Add a connector**

Choose a service from the list or enter its address.

*For a project connector that asks a member to sign in, explain what happens to the sign-in under the current rules.*

**Sign in to Linear for Finance**

Bots you select can use this sign-in for other members' requests. Leaving Finance won't disconnect Linear. You can revoke access in Linear.

*After sign-in, name the member who completed it.*

**Sam signed in to Linear**

### Choosing bots for a project connector

**Which Finance bots can use Stripe?**

Only the bots you select can use this connector, and only in Finance. New bots start without access. Stripe's tool settings apply to each selected bot.

**Save changes**

*For GitHub, show this beside the bot selection.*

Only bots you select can fetch code from private repositories through this connector, even on the project computer.

### Looking up a project decision in a direct chat

*Example after Fig has permission to read the decision. Link to the original message. Offer the action only when the member can post there and a project bot can check Stripe.*

We agreed to refund Acme on Tuesday. I can check whether it went through using Stripe in Finance.

**View decision in Finance**

*Under the answer, show the message and any files it would send, with **Reject** and **Send**. Address the bot that can do the work, even when it's the same bot. Wait for the member to send it.*

**Ask Fig in Finance**

Sent as you. Anyone in Finance, now or later, can see it and any reply.

> Did Acme's refund go through?

**Reject** · **Send**

### Looking for a private document in a project chat

*Prompt for the bot. Sugabots must keep private work out of the project before the bot sees the request.*

When you can't find something in this project, say where you looked. If it might be private, suggest asking you in a direct chat. Avoid guessing what exists in private chats.

*Example reply in Finance.*

I couldn't find that document in Finance. If we worked on it privately, ask me in our direct chat. You can share the version you want here.

### Connector tool settings

- **Allow** · The bot can use this tool without asking first, including when it makes changes.
- **Ask** · Review each action before the bot runs it.
- **Deny** · The bot can't use this tool.

### Making a Private project Public

**Make Finance public?**

The workspace Owner, Admins and anyone with the Member role will be able to find and join Finance. Once they join, they can read earlier chats, open files and see past automation results. Current members keep their roles.

*When Guest access is available, add “Guests still need an invitation.”*

**Keep private** · **Make Finance public**

### Project bot list

**Fig** · **Default**

**Scout** · **Make default**

The default bot answers project messages that aren't addressed to anyone. Automations set to **Use project default** follow this choice.

### Removing the default bot

**Choose a new default before removing Fig.**

The bot you choose will answer new messages by default and run automations set to **Use project default**.

*If Fig is the last bot, use this message instead.*

**Remove the last bot from Finance?**

You can keep chatting and working with files. Automations can't run until a bot is available again.

**Cancel** · **Remove Fig**

### When another Manager deletes the default bot

**Finance needs a new default bot**

Fig was deleted. You can still mention Scout directly. Until a Manager chooses a default, no bot will answer unaddressed messages and automations that use the project default can't run.

*Only project Managers see this action.*

**Choose default bot**

### Choosing a bot for an automation

- **Use project default** · This automation follows the project's default, even if it changes.
- **Fig** · Only Fig can run this automation.

### Setting a routine

*Default to the member's local time zone in both chat and settings. Show the zone with the proposed time.*

**Every weekday at 9 AM**

**Time zone** · Sydney, Australia

This routine stays on Sydney time until you change its time zone.

**Change time zone**

### Choosing a time zone in Usage

*Show the viewer's local time zone next to the selected month.*

**April 2026** · **Sydney, Australia**

**Change report time zone**

Daily and monthly totals use this time zone. Changing it affects only this report.

### Explaining costs in Usage

- **Reported** · The provider gave us the amount.
- **Estimated** · We used the model's published rates.
- **Covered** · No separate charge per request. Subscription fees and local hosting costs aren't included.
- **Unknown** · We counted the request but couldn't determine its cost.

*When costs are missing, show the count next to the total. Use the actual number of requests.*

This total excludes 3 requests with unknown costs.

### An automation's chosen bot is unavailable

**Fig is unavailable in Finance.**

A project Manager can add Fig back or choose another bot for this automation.

### An automation has no bot to run it

**Finance needs a bot to run this automation.**

Add a bot to Finance or ask a project Manager to add one. Your automation settings are saved.

### Running a paused automation

**Paused after two failed runs**

Starting a run keeps this automation paused. Choose **Resume** to turn routines and triggers back on.

**Start a run** · **Resume**

*Only members who can edit the automation see the second sentence and Resume.*

### Stopping one run

**Stop this run?**

Fig will stop working on this report. Pending approvals will be withdrawn. Future runs will stay scheduled. Actions already sent can't be undone.

**Keep running** · **Stop run**

### Choosing no authentication for a webhook

*Keep authentication on by default. Show this warning before someone chooses No authentication. A blank secret must never turn authentication off.*

**Allow requests without authentication?**

Anyone with the webhook address can start this automation. Runs can incur costs and use tools set to **Allow** without asking you.

**Keep authentication** · **Use no authentication**

### Saving a webhook secret

*When Sugabots generates a secret, show it once to the member who requested it.*

**Copy your webhook secret now**

You'll need it to set up the service that calls this webhook. Once you close this window, you can only replace the secret.

**Copy secret** · **Done**

*For a saved secret, including one supplied by another service, show only its status and the action available to an editor.*

**Secret saved** · **Replace secret**

**Replace the webhook secret?**

The old secret will stop working immediately. Update the service that calls this webhook to use the new secret.

**Cancel** · **Replace secret**

### Deleting an automation

**Delete Weekly report?**

This stops active runs, cancels queued runs and withdraws pending approval requests. Past runs, messages and files stay available. Actions already sent, such as emails, can't be undone.

**Cancel** · **Delete automation**

### Opening an older report from an automation result

**Weekly report · Version 3**

You're viewing the version from Monday's run. Open the latest version to edit this file or ask for changes.

**Open latest version**

### Asking for edits to a report

*Show the bot's name and destination before sending. Use the bot that created the file while it's in the project. If it's unavailable, show the current default instead.*

**Ask Fig to suggest changes**

Your request will appear in Monday's run chat. Everyone in Finance can read it.

**Cancel** · **Send to Fig**

*If the original bot is unavailable, explain the change above the actions.*

Fig is no longer in Finance. Your request will go to Scout, the project's default bot.

## Docs

*Use the opening explanation in the [introduction](content/introduction.mdx). Replace the corresponding sections in [Bots](content/bots.mdx), [Chats](content/chats.mdx) and [Projects](content/projects.mdx). Update interactive examples with the same release.*

### Who can see my work with a bot?

**Share the bot without sharing the work you've done with it. Share the work by putting it in a project.**

Suppose you and a teammate both use Fig. You ask Fig to help with a draft. Your teammate opens Fig and starts their own chat. They can't see your draft or what you said to Fig.

When you're ready, share the finished version with Marketing. Current and future members of Marketing can read what you shared. They won't see your other drafts or gain access to the services you connected privately.

- **Direct chats.** Each chat has its own messages. Your direct chats with the same bot in the same workspace use the same private files, computer, connectors and automations. The bot can create and edit those files without asking again. You decide what to share.
- **Project chats.** You can start a project with just your teammates and files. Everyone who joins can read the chats there. The first Shared bot you add answers by default. A Manager can choose a different default in the project's bot list. Adding Fig to another project doesn't carry over your files or tools.
- **Computers.** Project Managers choose which bots can use the project's computer. Those bots can read each other's working files. In direct chats, you control the separate computer for your work with Fig. Bots save finished work in **Files**, which survives a computer reset.
- **Connectors.** Project Managers choose which bots can use each connector. Even if Fig can use Stripe in Finance, it can't use Finance's Stripe connector in your direct chat. A service you connect in a direct chat stays private to your work with that bot.
- **Bot instructions.** Anyone who can use a Shared bot can read its instructions. Keep sensitive details in your direct chat or in a project with the right members.
- **Personal subscriptions.** Only you can use your model subscription, and only in direct chats. A project uses the workspace's credentials when it needs to sign in to a model provider.

### How do I set up a bot?

Start a private chat and describe the work you want help with. Your bot will suggest instructions. Ask for changes until the wording looks right. For a Shared bot, check the full text for private details, then choose **Approve and publish**. Your setup chat stays private.

Later, a bot Manager can ask Fig to suggest an update in their own direct chat. The instructions change only after a Manager approves the new text.

### How do I share responsibility for a bot?

Only you can use your Personal bot. If you want teammates to use the same instructions, create a Shared bot. Everyone in the workspace can use it and read its instructions.

When you create a Shared bot, you're its first Manager. To let a teammate change the model, instructions or other settings, open the bot's settings and choose **Bot Managers** → **Add Manager**. Every Shared bot needs at least one Manager. Appoint another before removing yourself.

*Update the bot rows in [Members and roles](src/roles.ts) at release. Remove the visibility switch and private bot invitations from [Bots](content/bots.mdx).*

*For [Your first workspace](content/first-workspace.mdx) and [Members and roles](content/members-and-roles.mdx), replace the setup and role descriptions. Update the permissions table from the same rules.*

### What happens when I sign up?

Signing up makes you a user on this server. Create a workspace to become its first member and Owner, or accept an invitation to join an existing one. You can belong to several workspaces and have a different role in each.

When a model is available, you start with a Personal bot named Assistant. You can change its instructions, rename it, unpin it or delete it. You can ask any bot in a direct chat to help you find work.

### Who can manage what?

- **Server** · An Operator runs the installation. Being an Operator gives no access to your workspace.
- **Workspace** · The Owner and Admins manage settings, membership and usage. Someone with the Member role can create bots and projects, start direct chats and join Public projects.
- **Project** · Contributors can chat and work with files. Managers also manage access, settings, connectors and computers. A project can have several Managers.
- **Shared bot** · Bot Managers change its configuration. Managing Fig doesn't give someone access to your chats with Fig or any project that uses it.

*When Guests are available, add “Guests can work as Contributors only in the projects they’re invited to. They can ask a Manager to add a teammate or bot.”*

### Can an Admin read my work?

Only the Owner and Admins can open Workspace Settings. They can review costs, models, membership and Managers, even for Private projects. They can add themselves to a project, but they have to join before reading its chats or files.

Nobody else can join your direct chats. For a Personal bot, an Admin can check usage and configuration details, disable automations or connectors, or delete the bot. Your private chats and files stay yours.

### What happens when I leave?

You lose access to the workspace and its projects. Your direct chats and files stay private. They become available again when you rejoin the same workspace as the same user with a role that allows direct chats. Your private automations stay paused until you resume them.

If you're the only Manager of a project or Shared bot, appoint another Manager before leaving. If you're the Owner, hand over to an Admin or someone with the Member role first.

### What happens when I join a project?

You can read earlier chats and open existing files. Your unread count and mentions start when you join. Posting in a chat marks earlier messages and mentions there as read. A message with just a file counts once. A bot's reply counts when it finishes.

### Who answers a project message?

Mention a bot in the project to ask it directly. If you mention several bots, each can answer. If you reply to a bot without mentioning another bot, the bot you replied to answers.

If you write “@sam can you check this?” without replying to a bot, no bot starts work. Everyone in the project can see your message. If a teammate later asks Fig to summarize the chat, Fig can read your message and include it in the summary.

Write “Can you check this?” without addressing anyone and the project's default bot answers, if there is one.

Use **@everyone** to address all project members or **@here** for project members active in the workspace right now. For example, Sam can get a Finance **@here** while working in Marketing if Sam belongs to Finance. Notification preferences still apply. Neither mention by itself asks a bot to reply.

### Can I change or stop a reply?

Only the member who asked can redirect a bot while it works. If you send Fig new instructions while it's waiting for your approval, the pending request is withdrawn. Another member's message can't change your instructions or approve an action for you.

Anyone in the project can stop a reply. Stopping withdraws pending requests and keeps what the bot already wrote. An email already sent can't be recalled.

### Can I edit a file someone sent in chat?

Yes, if you have permission to edit and Sugabots supports that format. For example, a Word document sent in chat opens in the same editor as one you import through **Files**. Ordinary chats and **Files** open the latest version. You can download the original from **Version history** if you need formatting or images the editor couldn't import.

An automation result opens the version that run produced. If Friday's run updated Monday's report, you can still open Monday's result to see exactly what it said. Older versions are read-only. Choose **Open latest version** to edit the file or ask for changes.

When you ask for changes in the editor, you'll see which bot will answer before you send. If the bot that created the file is no longer in the project, the project's default bot takes the request. For a report, the request goes to the run's own chat.

The editor asks for suggestions you can review. In ordinary chat, a request to change a file can save a new version immediately.

If you have permission to edit project files, you can also delete them, even a PDF you can't edit in Sugabots. Deleting a file removes every version for everyone in the project.

### What happens when I finish a project chat?

Any project member can mark the chat **Resolved** for everyone. You can reopen it, and a new message reopens it automatically. Only a project Manager can delete the chat. That removes messages and raw tool results. The files you've saved or sent, including reports, stay in **Files** with their version history.

### Can I share a page by copying the preview link?

Anyone opening the link needs their own access to the file. The preview link expires and doesn't give someone permission to see the page.

### Can a bot use another project's files?

In a direct chat, Fig can see the names and descriptions of projects you can find. By default, Fig asks before reading their contents or making changes. Choose **Customize** to make exceptions. For example, let Fig read Finance without asking and still ask before editing a file there.

Your settings apply to your other direct chats with Fig in this workspace. **Allow once** approves a single request and leaves your settings unchanged. Other members, bots and automations get no access from your choices. After a material change to a Shared bot's instructions or model, you'll need to approve its access again.

### What can Fig remember in a project?

In Finance, Fig can look through Finance's chats and files. It can't search your private work, even when you're the one asking. If you wrote a draft together privately, ask Fig to find it in your direct chat. You choose what to share with Finance.

In a direct chat, Fig can look up a Finance decision you can read, even if Fig isn't one of the project's bots. Your project access settings apply. Fig can link to the decision and answer you privately. Nothing gets posted to Finance.

### Why does Fig suggest a message to Finance?

Fig can look up the decision to refund Acme in your direct chat. To check whether the refund went through, Fig needs to use Stripe in Finance.

Fig shows you the message and any files it would share. Choose **Send** or **Reject**. To change it, tell Fig what to change and it suggests a new one. Only when you choose **Send** does the message appear there under your name. Everyone in Finance can see your message and the answer. Your direct chat stays private.

If Scout is the bot with access to Stripe, the message addresses Scout. The same process works for tasks that need the project's computer.

*For [Automations](content/automations.mdx), replace the sections on running, pausing, scheduling and answering reports. Keep the provider-specific verification instructions.*

### Who can run an automation?

Project Managers and Contributors can create, change and delete automations. Any project member can choose **Start a run** or **Stop run**. Stopping a run withdraws pending approvals and leaves future runs scheduled.

*When Guest access is available, add “Guests can start existing automations. They can't create, change or delete them.”*

After two failed runs in a row, the automation pauses. You can still start one run. Even if it succeeds, routines and triggers stay paused until someone who can edit the automation chooses **Resume**.

### What time will my automation run?

Whether you ask a bot or use settings, a new routine starts with your local time zone. You can choose another. If you save 9 AM Sydney time, the routine keeps running at 9 AM in Sydney, even when you travel.

When a webhook or GitHub event starts a run, the bot uses UTC for dates like “today” unless you specify a time zone in the instructions. The report shows which time zone it used.

*For [Usage](content/usage.mdx) and [Models](content/models.mdx), replace the reporting and personal subscription guidance.*

### Can I use my model subscription with other members?

Your plan is available only in your own direct chats. In a Public or Private project, the workspace supplies any sign-in the model needs. Publishing a Shared bot doesn't give anyone access to your subscription.

### Why do two Admins see different totals in Usage?

Usage groups requests by day and month in your local time zone. A request just after midnight on May 1 in Sydney still falls in April in London. To compare totals, choose the same month and time zone in both reports. Changing the report time zone leaves your routines and everyone else's view unchanged.

### What does the total in Usage include?

Usage adds up the amounts your providers report and estimates for requests where we know the model's rates. A local model or a subscription can have costs outside Sugabots. Those requests show as **Covered**. If we can't determine a request's cost, you'll see it counted under **Unknown** and excluded from the total.

### Who answers a question about a report?

Reply to Monday's report in the automation feed to ask Fig, the bot that prepared it. Start a new question in the feed to ask the bot currently selected for the automation. If you chose **Use project default**, the project's current default bot answers new questions.

*For [Connectors](content/connectors.mdx) and [Tools and approvals](content/tools-and-approvals.mdx), replace the sections on bot access and approvals.*

### Who can use a connector?

Choose a service from the list or enter its address. In a project, a Manager chooses the bots that can use that connector. Adding a new bot gives it no access until a Manager selects it. In your direct chats with Fig, only your work with Fig can use the services you connect there.

Before signing in for a project, check which account you're connecting. Other members can ask the selected bots to use that sign-in. Leaving the project can leave it connected. You can revoke access at the service.

### Who approves an action?

Project Managers set up connectors. If you ask Fig to use a tool set to **Ask**, the request comes to you, even if Fig gets help from another bot. You need permission to perform the action. For a project automation, any project member with that permission can approve it.

For example, if you've reviewed a draft and tell Fig to email it to Sam, an email tool set to **Allow** sends it without another prompt. With **Ask**, you review the email before it goes out. With **Deny**, Fig can't send it through that tool.

These rules describe what other workspace members can see. Your bot can send relevant content to the model providers and connectors it uses.

## Website

*Use the headline and example in the [workspace section](../website/src/landing/workspace-section.tsx) in place of the line about one shared history. Use the questions and answers below for the website FAQ.*

### Across projects

**Share the bot without sharing the work you've done with it. Share the work by putting it in a project.**

Draft a launch plan with Fig in a direct chat. When you're ready, share the finished plan with Marketing. Your earlier drafts stay private.

*Use these examples side by side.*

**Only you** · Fig helps you work through three versions of your plan.

**Marketing** · Your team and Fig can work together on the version you shared.

### Who can see each project?

You can find a public project and read its description before you join. Once you join, you can see earlier chats and files. A private project appears in your project list only after you're added. Workspace Admins can manage access to a project and see its costs. They have to join to read what's inside.

### Can my teammates see my chats with a Shared bot?

Your direct chats stay private, even when your teammates use the same bot. In a project, everyone who joins can see the chats there.

### Who manages access and spending?

The workspace Owner and Admins manage membership and available models. They can review model costs by day, bot and model. Project Managers decide which bots can use each connector and which actions need approval.
