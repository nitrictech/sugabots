# Emoji Picker Popover

| | |
|---|---|
| Why | Keep reaction buttons compact and return focus to the trigger after a pick is accepted. |
| Use for | Picking an emoji on demand, such as adding a reaction to a message. |
| Don't use for | For an inline picker, use [Emoji Picker](./emoji-picker.md). For other overlay content, use [Popover](./popover.md). |
| Built on | Base UI Popover + [`PopoverContent`](./popover.md) + [Emoji Picker](./emoji-picker.md). |
| File | [emoji-picker-popover.tsx](../../screens/emoji-picker-popover.tsx) |
| Story | [Default](http://localhost:6006/?path=/story/product-emoji-picker-popover--default) |

- **`trigger` / `label`** — Supply the opening button and the picker's accessible name. [Story](http://localhost:6006/?path=/story/product-emoji-picker-popover--trigger-and-label)
- **`header`** — Add content above the picker. [Story](http://localhost:6006/?path=/story/product-emoji-picker-popover--header)
- **`onSelect`** — Return `true` to close or `false` to keep the picker open. [Story](http://localhost:6006/?path=/story/product-emoji-picker-popover--on-select)
- **`onOpenChange`** — Receive open and close changes. [Story](http://localhost:6006/?path=/story/product-emoji-picker-popover--on-open-change)
