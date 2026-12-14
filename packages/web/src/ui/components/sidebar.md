# Sidebar

| | |
|---|---|
| What | A side panel with configurable sections. |
| Use for | Persistent workspace navigation, such as projects and chats. |
| Don't use for | For a temporary edge panel, use [Sheet](./sheet.md) or [Drawer](./drawer.md). For a single disclosure, use [Collapsible](./collapsible.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/sidebar) |
| Ours | Changed: No keyboard shortcut. shadcn toggles the sidebar with ⌘B (Ctrl+B elsewhere), which browsers already use, Chrome to show and hide its bookmarks bar, and taking it over would surprise members. The toggle in each page's header puts it away and brings it back. [Story](http://localhost:6006/?path=/story/primitives-sidebar-changes--no-keyboard-shortcut) Changed: `SidebarSeparator` sets `data-horizontal:w-auto` in place of `w-auto`. Stock's `w-auto` loses to the separator's own `data-horizontal:w-full`, so with its `mx-2` the line ran 8px past the sidebar's right edge ([shadcn #7257](https://github.com/shadcn-ui/ui/issues/7257)). [Story](http://localhost:6006/?path=/story/primitives-sidebar-changes--separator-inset-on-both-sides) |
| Story | [Demo](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo) |

- **SidebarProvider** — Share open and collapsed state across the sidebar controls. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **Sidebar** — Render the collapsible panel itself. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **useSidebar** — Read or change sidebar state from another control. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarHeader** — Put the workspace switcher or heading at the top. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarFooter** — Keep the member menu or settings at the bottom. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarContent** — Put scrollable navigation between the header and footer. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarGroup** — Give related rows a heading and optional action. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarMenu** — List destinations or actions inside a group. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarMenuButton** — Mark the active destination. Direct SVG children get 16px sizing. Put bot faces in a centered avatar container to preserve their size. [Story](http://localhost:6006/?path=/story/primitives-sidebar-combinations--collapsible-group-with-avatars)
- **SidebarMenuAction** — Add a separate action next to a destination. [Story](http://localhost:6006/?path=/story/primitives-sidebar-combinations--collapsible-group-with-avatars)
- **SidebarMenuSub** — Show nested links, such as chats under a project. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarMenuBadge** — Show a row count, such as unread chats. [Story](http://localhost:6006/?path=/story/primitives-sidebar-combinations--collapsible-group-with-avatars)
- **SidebarMenuSkeleton** — Reserve space for rows while navigation loads. (No story: shadcn shows a snippet, not an example.)
- **SidebarTrigger** — Add a button to open or collapse the panel. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)
- **SidebarRail** — Let members toggle the panel from its edge. We don't use it: it looks like a resize handle but only folds the sidebar, so ours sits in a [Resizable](./resizable.md) panel instead. [Story](http://localhost:6006/?path=/story/primitives-sidebar-shadcn-examples--demo)

## Combinations

- [Collapsible group with one action, avatars, badges and menu actions on hover](http://localhost:6006/?path=/story/primitives-sidebar-combinations--collapsible-group-with-avatars)
