# useCommittedDraft

| | |
|---|---|
| What | A text draft that commits trimmed changes on blur or Enter in an input. Escape restores the saved value. |
| Use for | Editing one setting in place. Spread `fieldProps` onto an input or textarea. |
| Don't use for | For changes saved together on submit, use a [Field](./field.md) form. |
| Built on | React state and input events. |
| File | [use-committed-draft.ts](../primitives/use-committed-draft.ts) |

- **`saved` / `onCommit`** — Start from the saved text and pass changes to the callback. A rejected promise restores the saved text. Key the field by `saved` if it can change elsewhere.
- **`allowEmpty`** — Allow blank values.
- **`pending`** — Restore the saved value while a save is in flight.
