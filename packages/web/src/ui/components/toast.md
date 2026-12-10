# Toast

| | |
|---|---|
| What | A brief notice that disappears. |
| Use for | Feedback after an action, such as a save or copy. |
| Don't use for | For a message that must stay visible, use [Alert](./alert.md). For a field error, use [Field](./field.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/toast) |
| Ours | Custom: shadcn’s Toast isn’t installed. Our own `toast.tsx` has its file name until it’s [replaced](./to-replace.md). |

- **Types** — Pick success, info, warning, error, or loading to match the result.
- **Action** — Offer a short follow-up such as Undo.
- **Promise** — Update one notice as work starts, succeeds, or fails.
