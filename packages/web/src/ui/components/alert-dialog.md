# Alert Dialog

| | |
|---|---|
| What | A modal that shows an important message and asks for a response. |
| Use for | Confirm a hard-to-undo action such as deleting a bot, removing a member, disconnecting a connector, or leaving a project. |
| Don't use for | For a form or task, use [Dialog](./dialog.md). For a message that stays on the page, use [Alert](./alert.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/alert-dialog) |
| Ours | Stock |
| Story | [Demo](http://localhost:6006/?path=/story/shadcn-alert-dialog--demo) |

- **Basic** — Explain the consequence and offer Cancel and Continue. [Story](http://localhost:6006/?path=/story/shadcn-alert-dialog--basic)
- **Small** — Use for a short, focused confirmation. [Story](http://localhost:6006/?path=/story/shadcn-alert-dialog--small)
- **Media** — Add an icon or image when it helps identify what’s at stake. [Story](http://localhost:6006/?path=/story/shadcn-alert-dialog--media)
- **Small with Media** — Add media to a compact confirmation. [Story](http://localhost:6006/?path=/story/shadcn-alert-dialog--small-with-media)
- **Destructive** — Use `AlertDialogCancel` and `AlertDialogAction` in `AlertDialogFooter`. [Alert Dialog → Destructive][alert-dialog-destructive] [Story](http://localhost:6006/?path=/story/shadcn-alert-dialog--destructive)

## Combinations

- [Deletion pending with both buttons disabled](http://localhost:6006/?path=/story/combinations-alert-dialog--deletion-pending)
- [Retry confirmation with a failure alert](http://localhost:6006/?path=/story/combinations-alert-dialog--retry-failed)
