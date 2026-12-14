# Dialog

| | |
|---|---|
| What | A modal window for a focused task. |
| Use for | A form or task such as renaming a project or sharing a link. |
| Don't use for | For a hard-to-undo action, use [Alert Dialog](./alert-dialog.md). For an edge panel, use [Sheet](./sheet.md) or [Drawer](./drawer.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/dialog) |
| Ours | Changed: Keeps the backdrop on nested dialogs so confirmations dim the dialog beneath them. [Story](http://localhost:6006/?path=/story/primitives-dialog-changes--nested-backdrop) |
| Story | [Demo](http://localhost:6006/?path=/story/primitives-dialog-shadcn-examples--demo) |

- **Custom Close Button** — Replace the default close control when the task needs a visible text action. [Story](http://localhost:6006/?path=/story/primitives-dialog-shadcn-examples--custom-close-button)
- **No Close Button** — Hide the default close icon when a clear dismissal action is already present. [Story](http://localhost:6006/?path=/story/primitives-dialog-shadcn-examples--no-close-button)
- **Sticky Footer / Scrollable Content** — Cap the body height and use `overflow-y-auto` to keep the header and actions visible. Use `-mx-4 px-4` to put the scrollbar at the edge while keeping the text inset. For the shared scrollbar style, see [Scroll Area](./scroll-area.md). [Dialog → Sticky Footer](https://ui.shadcn.com/docs/components/base/dialog#sticky-footer), [Scrollable Content](https://ui.shadcn.com/docs/components/base/dialog#scrollable-content) [Sticky Footer](http://localhost:6006/?path=/story/primitives-dialog-shadcn-examples--sticky-footer) [Scrollable Content](http://localhost:6006/?path=/story/primitives-dialog-shadcn-examples--scrollable-content)

## Combinations

- [Scrollable form with a footer and close button](http://localhost:6006/?path=/story/primitives-dialog-combinations--scrollable-form)
- [Save failure alert above the footer](http://localhost:6006/?path=/story/primitives-dialog-combinations--save-failed)
