# Connector Mark

| | |
|---|---|
| Why | Keep connectors recognizable with brand logos and a fallback when a logo is missing. |
| Use for | Identifying a connector beside its name. |
| Don't use for | For a member or bot image, use [Avatar](./avatar.md). |
| Built on | Inline SVG + Lucide icons. |
| File | [connector-mark.tsx](../../screens/connector-mark.tsx) |
| Story | [Default](http://localhost:6006/?path=/story/product-connector-mark--default) |

- **`markId` / `name`** — Look up a logo by ID and derive fallback letters from the name. [Story](http://localhost:6006/?path=/story/product-connector-mark--mark-id-and-name)
- **`icon`** — Show a Lucide icon in place of the logo or letters. [Story](http://localhost:6006/?path=/story/product-connector-mark--icon)
- **`size`** — Choose `xs`, `md`, `sm`, `tile`, `default`, or `lg`, from smallest to largest. [Story](http://localhost:6006/?path=/story/product-connector-mark--size)
