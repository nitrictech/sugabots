# Unpublished wording for bot and project access

Keep these proposals out of the app, website and bot answers until the
corresponding behavior ships. For current wording, see [who can see your
work](content/introduction.mdx#who-can-see-my-work-with-a-bot), [earlier
shared chats](content/bots.mdx#where-did-my-earlier-chats-go) and
[sharing work with a project](content/tools-and-approvals.mdx#share-work-with-a-project).

## Guest invitations

*Require at least one project when inviting a Guest.*

**Guest** · Sam can work in the projects you choose. Sam can use their bots only inside those projects.

**Choose projects** · **Send invitation**

*Add the corresponding guidance where each permission matters.*

- **Members and roles** · Guests can work as Contributors only in the projects they're invited to. They can ask a Manager to add a teammate or bot.
- **Making a project Public** · Guests still need an invitation.
- **Project desktop** · Guests can't view or control the desktop by default.
- **Automations** · Guests can start existing automations. They can't create, change or delete them.

## Project mentions

*Use these descriptions with workspace presence. A mention of an individual
teammate can still prompt a bot to answer.*

- **@everyone** · All project members
- **@here** · Project members active anywhere in this workspace

*When someone mentions a nonmember, show only available actions. Offer a
link only if the recipient can already find the project.*

**You mentioned @sam, who isn't in Marketing.**

- **Add to Marketing** · Sam will be able to read earlier chats and files.
- **Ask a Manager** · Send a request to Marketing's Managers. Sam won't receive your message.
- **Let them know** · Send Sam a link to the project listing. Your message stays in the project.
- **Dismiss**

**Scout isn't in Finance.** Adding Scout lets it read the project's chat history.

**Add Scout to Finance** · **Ask a Manager** · **Cancel**

## Preview links

*Check access on every open before promising this.*

Anyone opening the link needs their own access to the file. The preview
link expires and doesn't give someone permission to see the page.

## Project computers

*Use with per-bot GitHub sign-in on a shared computer.*

Only bots you select can fetch code from private repositories through this
connector, even on the project computer. Other bots with computer access
can still read files left there.

*When a reset or upgrade can wait, name the members and bots using the
computer. Offer the override only to project Managers.*

**The Finance computer is in use**

Resetting now will disconnect Sam, interrupt Fig and erase working files and installed programs. Files saved in **Files** will stay available.

**Wait** · **Reset now**

Upgrading now will disconnect Sam and interrupt Fig. Open tabs and programs will close. Unsaved changes and programs installed outside the work folder may be lost.

**Wait** · **Upgrade now**
