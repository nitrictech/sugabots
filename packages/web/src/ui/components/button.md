# Button

| | |
|---|---|
| What | A control that runs an action. |
| Use for | Save, submit, cancel, or open something. Use the icon size and [Tooltip](./tooltip.md) for an icon-only action. |
| Don't use for | For a pressed state, use [Toggle](./toggle.md). For related actions, use [Button Group](./button-group.md). |
| Docs | [shadcn](https://ui.shadcn.com/docs/components/base/button) |
| Ours | Stock |
| Story | [Demo](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--demo) |

- **Size** — Match the surrounding controls. Use `icon` for a regular icon button or `icon-sm` in a dense row. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--size)
- **Default** — Use for the primary action. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--default)
- **Outline** — Use for a secondary action that needs a visible edge. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--outline)
- **Secondary** — Use for a supporting action with a filled background. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--secondary)
- **Ghost** — Use for a quiet action in a toolbar or row. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--ghost)
- **Destructive** — Mark a destructive action. Use [Alert Dialog](./alert-dialog.md) when it needs confirmation. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--destructive)
- **Link** — Use for an action that should look like a text link. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--link)
- **Icon** — Use for an icon-only action. Give it an accessible name. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--icon)
- **With Icon** — Add a Lucide icon before or after a visible label. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--with-icon)
- **Spinner** — Show that the button’s action is running. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--spinner)
- **Button Group** — Join related actions in one control group. [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--button-group)
- **As Link** — Apply `buttonVariants` to the router’s `Link`. The stock example shows an anchor. In the app, only a primitive may own a raw anchor. [Button → As Link][button-as-link] [Story](http://localhost:6006/?path=/story/primitives-button-shadcn-examples--as-link)

## Combinations

- [Small destructive button with a leading icon](http://localhost:6006/?path=/story/primitives-button-combinations--small-destructive-with-icon)
