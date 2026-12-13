# UI components

Start with the member's task. The app uses shadcn/ui (Base UI, neutral Nova, `base-nova`), Tailwind v4 and [Suga Icons](https://github.com/nitrictech/suga-icons).

Import icons from `@nitric/suga-icons`. Use the default 16px drawing or a dedicated 12px or 20px version when available, such as `Plus20`. Leave the stroke width alone. Icons are decorative by default. Label the control that contains one. If an icon conveys information on its own, give it a role, `aria-hidden={false}` and an accessible name.

## Choosing a component

1. Reuse a [pattern](#patterns) for the task. Otherwise compose [primitives](primitives/) with their documented options. Check the [alternatives](#alternatives) and [components to replace](components/to-replace.md) before importing.
2. Use [Storybook](http://localhost:6006/) as the catalog. With the Storybook MCP, find components with `docs-list` and check their APIs with `docs-show`. If MCP is unavailable or incomplete, read the source JSDoc, prop types and stories directly.
3. If nothing fits, explain what you checked and why. Propose a pattern for a recurring task or a primitive for a missing building block. Ask the UI owner before adding either, changing a design token, customizing a component or replacing a stock component.

Custom components document usage in JSDoc, prop types and colocated stories. For shadcn, use the generated Docs and examples. See [Combinations](primitives/combinations/) for options used together in the app and [Changes](primitives/changes/) for approved behavior that differs from stock.

## Layer boundaries

| Layer | Responsibility |
|---|---|
| [Design tokens](tokens/) | Define shared theme values. Keep product styles with the product. |
| [Primitives](primitives/) | Only primitives draw raw controls, import Base UI or define visual variants. They can use design tokens and other primitives. |
| [Patterns](patterns/) | Compose primitives and other patterns without cycles. Accept data and callbacks from the product. |

Screens, routes and the shell own product data and actions. Keep imports from the rest of the app, contracts, the SDK, routing and data fetching out of all three UI layers.

Pass layout classes only. This includes plain HTML in screens, routes and the shell. Product components such as a slide preview or a chat bubble follow the same rules.

## Layout and typography

Use [Sign In](../screens/SignIn.tsx) as a reference. Choose a heading's level from the document outline. Give sibling sections the same heading style, even when one contains cards and another contains a list.

| What the text names | What to use |
|---|---|
| [A page](#page-layouts) | `Page` supplies the h1 in the content column. `Breadcrumb` shows ancestor links and the current page as plain text with `aria-current="page"`. Keep chat and editor titles compact with `"subpage"` beside the navigation. Use `"toolbar"` to align a title with actions. |
| A section of the page | Pass `label` to `SettingsGroup` for a card of rows. For other layouts use `Heading variant="section"`. Let the variant set the size. |
| A form control | Use [Label](http://localhost:6006/?path=/docs/primitives-label-shadcn-examples--docs) or [FieldLabel](http://localhost:6006/?path=/docs/primitives-field-shadcn-examples--docs) with `htmlFor` pointing to the control's ID. |
| A secondary group within a section | Use `Heading variant="label"` for groups such as suggested models. |
| A group of navigation items | Use `SidebarGroupLabel` or `DropdownMenuLabel` in the corresponding component. |

```tsx
import { Stack } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

<Surface as="section" aria-labelledby="access" variant="muted" padding={4} radius="xl">
	<Stack gap={1}>
		<Heading id="access" level={2} variant="section">Project access</Heading>
		<Text as="p" size="sm" tone="muted">Only invited members can join this project.</Text>
	</Stack>
</Surface>
```

Use `Stack` for a column and [Row](http://localhost:6006/?path=/docs/primitives-row--docs) for items side by side. Set `wrap` on `Row` when items can flow onto another line.

Use `<Surface variant="card">` for a group of rows sharing a border. Use `ListRow` for a clickable row inside it and `Skeleton` for a loading placeholder. Choose `Card` when its header, content and footer fit the task.

| Task | Example |
|---|---|
| Inset a region's contents | Keep the structural HTML. A `main`, `section`, `form`, list or layout `div` can use Tailwind spacing steps such as `px-4 md:px-6`. Breakpoints and container queries can adjust them. Safe-area padding such as `pt-safe-or-3` takes the same steps. |
| Change the space inside a control or surface | Use its props, such as `<Button size="sm">` or `<Surface padding={4}>`. Padding classes on primitives, patterns, text or controls and padding applied through a child selector fail lint. |
| Fit a long name or URL | Use `wrap-anywhere` to break a word only when needed. Use `truncate` when the full text is available elsewhere. |
| Preview long content | Wrap noninteractive content in [OverflowFade](http://localhost:6006/?path=/docs/primitives-overflow-fade--docs). Set `lines` for the number of readable lines before the fade. Use `as="span"` inside a `ListRow` that opens the full content. For an inline disclosure, use `onOverflowChange` to decide when to offer it, pass `expanded`, and keep the button outside the preview. Always offer the full version when the preview omits or reformats information. |
| Move focus after navigation | A heading or structural container can take `tabIndex={-1}` for programmatic focus. |
| Let the keyboard scroll a region | Give the region an accessible name. Use `tabIndex={0}` with `overflow-x-auto` on the scrolling container. Use a primitive for a region that acts as a control. |

## Patterns

Use the same pattern for the same task across the app. Import its building blocks directly from primitives when composing a different task. Choose an existing control before adding a screen-specific variation. Name sections for what they control and put brief help beside what it explains.

| Task | Composition |
|---|---|
| Settings | Give [SettingsPage](http://localhost:6006/?path=/docs/patterns-settings-page--docs) a `title` for the h1 above the groups. Omit it inside a `Page` or panel that already supplies a title. `SettingsGroup` labels are h2 by default. Use `headingLevel={3}` inside a dialog or panel with an h2 title. For a new layout, see shadcn's [controls][preferences], [text fields][account] and [linked rows][payments]. |
| Form rows | Put `FieldDescription` below `FieldLabel` in `FieldContent`. Connect help and errors to the control with `aria-describedby`. Keep a labeled `Switch` in the row for an on/off setting. [Field examples](primitives/combinations/field.stories.tsx) |
| Compare records by column | Put `Table` in `Card` with a `CardTitle` and a labeled small outline button in `CardAction`. Use medium-weight names and muted details. [Table example](primitives/combinations/card.stories.tsx) |
| Browse a list by name or group | Use an open list of `Item` links when members scan names and open individual entries. Separate rows with space. For groups such as Today and Yesterday, see [Grouped lists](#grouped-lists). |
| Empty page | Center [EmptyState](http://localhost:6006/?path=/docs/patterns-empty-state--docs) with a title, a brief explanation and an action the member can take. For an empty directory, the visible title is the page’s h1. |
| Create an automation or connector | Open a full-page form from each list. |
| New project | Use [DialogForm](http://localhost:6006/?path=/docs/patterns-dialog-form--docs) with one `FieldGroup` and labels above their fields. Use [ChoiceCards](patterns/choice-cards.tsx) for who can join and [ProjectColorPicker](../shell/AvatarPicker.tsx) for the same palette as project settings. |
| Confirm a destructive action | Use [DeleteDialog](http://localhost:6006/?path=/docs/patterns-delete-dialog--docs). Explain the consequence, name the action and let Cancel take focus. |
| Failed run | Show an error title, a short explanation and a “View run” link in `AlertAction`. Check the padding, text weight and action alignment against Nova. [Alert example](primitives/combinations/alert.stories.tsx) |
| Model and bot pickers | Use `SelectTrigger` for a short list or `ComboboxInput` for a searchable one. |
| Filter a list | Use [FilterField](http://localhost:6006/?path=/docs/patterns-filter-field--docs) to narrow the list in view. Name the items in the label, such as “Filter tools”. Escape clears the filter. |
| Global search | Use “Search” for finding items across the workspace. For a shortcut, put the icon in the start addon of an [InputGroup](primitives/combinations/input-group.stories.tsx) and `Kbd` directly in the end addon. |
| Compare values | Use [BarChart](primitives/bar-chart.tsx) for an interactive series and [ComparisonBar](primitives/comparison-bar.tsx) beside a visible value in a list. Use [Meter](primitives/meter.tsx) for capacity. |
| Steps | Use [Stepper](primitives/stepper.tsx) to show the current step in a short sequence. Keep Back and Continue separate. Use [Progress](primitives/progress.tsx) for measured completion. |
| Actions and navigation | Use `Button` for actions. Give icon-only buttons an accessible name and a tooltip. For button-like navigation, apply `buttonVariants` to the router's `Link`. Base UI's `Button` keeps the button role even with `nativeButton={false}`. A primitive's `render` target may be an unstyled anchor. Standalone anchors fail lint. |

[preferences]: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/base/blocks/preview-02/cards/preferences.tsx
[account]: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/base/blocks/preview-02/cards/account-access.tsx
[payments]: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/base/blocks/preview-02/cards/payments.tsx

## Page layouts

Use one title per page. `place` supplies the breadcrumb and Back destination.

```tsx
<Page title="Settings" place={place}><SettingsPage>{groups}</SettingsPage></Page>;
<SettingsPage title="Workspace settings">{groups}</SettingsPage>;
<DirectoryPage title="Projects" place={{ kind: "homeChild" }} loading={isPending}
  add={canCreate && { label: "New project", onClick: create }}
  empty={loaded && projects.length === 0 && { title: "No projects yet", icon: <FolderOpen /> }}>
  {rows}
</DirectoryPage>;
```

## Grouped lists

See [Files](http://localhost:6006/?path=/story/views-files--list) and [long names on a phone](http://localhost:6006/?path=/story/views-files--long-names-on-a-phone) in Storybook. The [Files screen](../screens/Files.tsx) composes the list from existing primitives.

- Pass a filter or summary as `toolbar`. `DirectoryPage` puts `add` beside it on desktop, opposite Back on phones and below the explanation when empty. Keep shared state and file inputs outside the triggers.
- Set `loading` only for the initial request and `empty` only for an empty collection. Refreshing or filtering to zero matches keeps the title and controls.
- Use `DirectoryGroup` and `DirectoryRow` for grouped lists. Keep independent actions and alerts outside the row's link.
- Use `Stack gap={6}` between groups. Put each level-two `Heading` and a flexible `Separator` side by side in a `Row`. Name the `ul` with `aria-labelledby` pointing to the heading. Omit empty groups when filtering.
- In Files, keep Today and Yesterday above rows that show only a time. Show Earlier only after another visible group. When [only older files](http://localhost:6006/?path=/story/views-files--only-older-files) remain, including after filtering, put the dated rows directly below the filter.
- In each `li`, render the whole `Item` as the link so its focus ring includes the icon, name, details and time. Keep the actions button beside the link as a separate tab stop.
- Let names wrap, including long words. Use small muted text for details. Move the time from the right edge to the details on a phone.

## Alternatives

- **Charts** use [TanStack Charts](https://tanstack.com/charts/latest) inside primitives. Let the screen format values and supply labels. Load the chart when the screen needs it.
- **Toast** is for brief results such as a save, optionally with an action like Undo. The planned replacement for our custom `toast.tsx` is [shadcn's Base UI Toast](https://ui.shadcn.com/docs/components/base/toast). It isn't installed yet. Don't add new imports of the custom file. Sonner is only for upstream examples. Use `Alert` for a message that must stay visible and `FieldError` for a field error.

## Approved changes

The [shadcn registry](../../scripts/shadcn-components.ts) records installed primitives, approved changes to their source and the examples to generate. Stock includes the [automatic icon conversion](../../scripts/shadcn-icons.ts), which also keeps Spinner's “Loading” status accessible. Follow the [installation steps](../../../../CONTRIBUTING.md#install-a-shadcn-primitive) for approved additions. Record the reason for other exceptions here or beside the change. Remove unapproved or unexplained customizations.

### Design tokens

Use the [token reference](http://localhost:6006/?path=/story/tokens-reference--colors) for colors, typography, spacing and radius. [app.css](../app.css) loads Tailwind, shadcn utilities and fonts before these files, in order.

1. [theme.css](tokens/theme.css) is the stock neutral Base Nova theme starting at `@custom-variant dark`. Regenerate with `bunx shadcn@4.23.0 apply nova` in a scratch project with the same [components.json](../../components.json) to protect approved changes.
2. [overrides.css](tokens/overrides.css) imports the palettes and defines shared roles, typography and corner radius. Rubik uses 15px for small controls and 13px for secondary labels at a 16px root. JetBrains Mono is for code. The extra roles `success` and `warning` keep status messages distinct.
3. Each [palette](tokens/themes/) defines its own colors under `data-theme`. The `.dark` class controls dark mode. Paper and Espresso also apply before a palette is set. System follows the device and uses the saved palette for each mode.

To add a theme, copy a palette from the same mode, change its `data-theme` value and colors, and import it in [overrides.css](tokens/overrides.css). Only the defaults match a missing `data-theme`. Add the value and label to the matching list in [theme.ts](../lib/theme.ts) for Appearance and the Storybook toolbar.

Use sidebar roles for navigation, primary for actions and accent for highlighted rows. Light themes use `--rail` and `--rail-border` for the icon rail. The reading pane uses background, with cards and popovers above it.

Keep bot tints, member names, the member's own bubble, suggestions and slide colors in their screens. Palette classes are limited to approved files and hues. [page-frame.ts](../lib/page-frame.ts) preserves the names the file tools document for embedded bot pages.

### Shared controls

- [List Row](http://localhost:6006/?path=/docs/primitives-list-row--docs) groups rows under one border. Use a passive row when it contains an independent control.
- [Page Actions](http://localhost:6006/?path=/docs/primitives-page-actions--docs) keeps the accessible names of Back and Add when their labels give way to 44px controls on phones.
- [Status](http://localhost:6006/?path=/docs/primitives-status--docs) pairs a dot with a label and announces a check result without moving focus.
- [Dialog Panel](http://localhost:6006/?path=/docs/primitives-dialog-panel--docs) keeps the title and actions in view while the body scrolls above a phone keyboard.
- [Dialog Choices](http://localhost:6006/?path=/docs/primitives-dialog-choices--docs) gives actions equal space along the panel's bottom edge and keeps keyboard focus visible inside it.

### Layout and controls

- On [scrolling dialogs](primitives/combinations/dialog.stories.tsx), use `max-h-dialog-body overflow-y-auto -mx-4 px-4` on the body to keep actions visible and the scrollbar at the edge. [layout.css](../screens/layout.css) names Nova's 50vh limit because lint bans bracketed values.
- Use `w-auto` on `DropdownMenuContent` opened from icons or short labels so items don't wrap to the trigger width.
- Use `field-sizing-fixed resize-y` on `Textarea` for long descriptions so members can drag them taller.

### Sidebar

- In a [collapsible group](primitives/combinations/sidebar.stories.tsx), keep the chevron beside the label without `ml-auto`. The right edge has room for one `SidebarGroupAction`. Use `Avatar` size `sm` for faces (24px is the closest stock size to 22px).
- A row's badge and action share the right edge. Pair `SidebarMenuAction showOnHover` with `group-hover/menu-item:hidden group-focus-within/menu-item:hidden` on `SidebarMenuBadge`. Push a `Kbd` shortcut to the end of `SidebarMenuButton` with `ml-auto`.
- [Shell](../shell/Shell.tsx) uses `ResizablePanel` so members can drag the sidebar wider or narrower. `SidebarRail` only folds. The header toggle collapses the panel. Give [Sidebar](../shell/Sidebar.tsx) `collapsible="none"` and `w-full` so the panel sets the width. Use `h-visible min-h-0` on `SidebarProvider` so content scrolls between Search and the account menu.
- Beside the [icon rail](../shell/IconRail.tsx), use `flex-row overflow-hidden` on the frame and `min-w-0` on [OwnerSidebar](../shell/OwnerSidebar.tsx) so long titles can't push controls out of view. `w-sidebar-icon-rail` in [icon-rail.css](../shell/icon-rail.css) gives the rail its icon width plus a 1px border without a bracketed value.
- On the rail, `p-1 [&_svg]:size-auto` on `SidebarMenuButton` centers 24px faces and project tiles without shrinking icons to 16px. Put the unread or needs-you dot on `SidebarMenuItem` at the mark's corner so it stays visible when the sidebar folds.
- In bot and project rows, use [RowName and RowEnd](../shell/SidebarBot.tsx) inside `SidebarMenuButton` or `SidebarMenuSubButton`. Truncate the name and bold it for new activity. Keep unread, needs-you and problem marks in a separate `ml-auto shrink-0` span so long names can't squeeze them.
- Keep [OwnerWork](../shell/OwnerWork.tsx) in `SidebarContent`. Its two-line chat rows and Resolve action on hover don't fit a single-line menu button.

## Finishing a change

Once the design is settled, check the whole page in light and dark at wide and narrow widths. Include relevant hover, keyboard focus, disabled, loading, empty, error, overflow and scrolling states. Follow the [story and lint instructions](../../../../CONTRIBUTING.md#ui-development). After removing a violation, run `bun run lint:ui --update` and commit the reductions for [components and controls](../../../../lint/ui-ratchet.json) and [classes on product elements](../../../../lint/ui-element-ratchet.json).
