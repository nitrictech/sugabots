# To replace

Don't import these files in new code. Use the replacement for each task. The [import rule](../../../../../.dependency-cruiser.cjs) reads the file links in the first column. After removing an import, run `bun run lint:ui --update` and commit the smaller [UI ratchet](../../../../../lint/ui-ratchet.json).

| File | Task | Replacement |
|---|---|---|
| [attention-dot.tsx](../../shell/attention-dot.tsx) | Attention mark | `Badge` with a dot icon |
| [back-button.tsx](../primitives/back-button.tsx) | Back control | Ghost icon `Button` for an action or a [link for navigation](../COMPONENTS.md#patterns) |
| [close-button.tsx](../patterns/close-button.tsx) | Close control | Ghost `Button` in size `icon-sm`, `DialogClose` or `SheetClose` |
| [copy-icon-button.tsx](../primitives/copy-icon-button.tsx) | Copy with result hint | Icon `Button` with `Tooltip` |
| [count-badge.tsx](../primitives/count-badge.tsx) | Count capped at 99+ | Default `Badge` |
| [file-row.tsx](../primitives/file-row.tsx) | File list row | `Item` with an icon or image |
| [fold-section.tsx](../primitives/fold-section.tsx) | Foldable sidebar section | `Collapsible` in a `SidebarGroup` |
| [icon-tile.tsx](../primitives/icon-tile.tsx) | Square icon holder | `Item` with an icon |
| [labelled-rule.tsx](../primitives/labelled-rule.tsx) | Labeled divider | `Separator` in a list or `FieldSeparator` with text |
| [letter-tile.tsx](../patterns/letter-tile.tsx) | Initial tile | `Avatar` with `AvatarFallback` |
| [member-avatar.tsx](../../screens/member-avatar.tsx) | Member photo or initials | `Avatar` with `AvatarFallback` |
| [more-menu.tsx](../primitives/more-menu.tsx) | More actions menu | `DropdownMenu` with an icon `Button` |
| [name-dialog.tsx](../../screens/name-dialog.tsx) | Rename form | `Dialog` with `Field` and `Input` |
| [note.tsx](../primitives/note.tsx) | Inline callout | `Alert` |
| [resize-handle.tsx](../primitives/resize-handle.tsx) | Pane resize handle | `ResizableHandle` |
| [search-field.tsx](../patterns/search-field.tsx) | Search box | `InputGroup` with an icon or `Kbd` |
| [section-label.tsx](../primitives/section-label.tsx) | Group heading | `FieldLegend`, `SidebarGroupLabel` or `DropdownMenuLabel` |
| [segmented-control.tsx](../primitives/segmented-control.tsx) | Compact choice | Outline `ToggleGroup` for values or `Tabs` for panels |
| [sidebar-row.ts](../primitives/sidebar-row.ts) | Sidebar row styles | `SidebarMenuButton` |
| [tip.tsx](../patterns/tip.tsx) | Tooltip wrapper | `Tooltip` with `TooltipTrigger` and `TooltipContent` |
| [title-tag.tsx](../primitives/title-tag.tsx) | Name or role tag | Secondary `Badge` |
| [toast.tsx](../primitives/toast.tsx) | Brief notice | [shadcn's Base UI Toast](../COMPONENTS.md#alternatives) once installed |
| [typing-dots.tsx](../primitives/typing-dots.tsx) | Typing indicator | `Spinner` sized to the surrounding text |
| [warning-text.tsx](../primitives/warning-text.tsx) | Warning line | Destructive `Alert` or `FieldError` |
