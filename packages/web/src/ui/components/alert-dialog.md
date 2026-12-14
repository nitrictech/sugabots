# Alert Dialog

| | |
|---|---|
| What | A modal that shows an important message and asks for a response. |
| Use for | Confirm a hard-to-undo action such as deleting a bot, removing a member, disconnecting a connector, or leaving a project. |
| Don't use for | For a form or task, use [Dialog](./dialog.md). For a message that stays on the page, use [Alert](./alert.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/alert-dialog) |
| Ours | Stock |
| Story | [Demo](http://localhost:6006/?path=/story/primitives-alert-dialog-shadcn-examples--demo) |

- **Basic** — Explain the consequence and offer Cancel and Continue. [Story](http://localhost:6006/?path=/story/primitives-alert-dialog-shadcn-examples--basic)
- **Small** — Use for a short, focused confirmation. [Story](http://localhost:6006/?path=/story/primitives-alert-dialog-shadcn-examples--small)
- **Media** — Add an icon or image when it helps identify what’s at stake. [Story](http://localhost:6006/?path=/story/primitives-alert-dialog-shadcn-examples--media)
- **Small with Media** — Add media to a compact confirmation. [Story](http://localhost:6006/?path=/story/primitives-alert-dialog-shadcn-examples--small-with-media)
- **Destructive** — Use `AlertDialogCancel` and `AlertDialogAction` in `AlertDialogFooter`. [Alert Dialog → Destructive][alert-dialog-destructive] [Story](http://localhost:6006/?path=/story/primitives-alert-dialog-shadcn-examples--destructive)

## Combinations

- [Deletion pending with both buttons disabled](http://localhost:6006/?path=/story/primitives-alert-dialog-combinations--deletion-pending)
- [Retry confirmation with a failure alert](http://localhost:6006/?path=/story/primitives-alert-dialog-combinations--retry-failed)
