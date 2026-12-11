# useCopy

| | |
|---|---|
| What | Copies text and reports success or failure in the control's label for two seconds. |
| Use for | A copy button that needs to show its result. |
| Don't use for | For brief feedback after another action, use [Toast](./toast.md). |
| Built on | React state and the Clipboard API. |
| File | [use-copy.ts](../primitives/use-copy.ts) |

- **`idleLabel`** — Set the default label.
- **`copy(text)` / `copied` / `label`** — Copy text, check for success, and read the current label.
