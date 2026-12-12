# UI components

Start with the task the member needs to complete. The app uses shadcn/ui (Base UI / Nova, `base-nova`), Tailwind v4 and Lucide icons.

## Choosing a component

1. Use an existing [pattern](patterns/) for a recurring task. Start with [SettingsPage](patterns/settings-page.tsx), [DialogForm](patterns/dialog-form.tsx), [DeleteDialog](patterns/delete-dialog.tsx) or [EmptyState](patterns/empty-state.tsx) when one fits.
2. Otherwise compose [primitives](primitives/) with their documented options. Check the [component list](#components) and shadcn examples. Avoid the [components to replace](components/to-replace.md).
3. If several screens need the same composition, propose a pattern to the UI owner.
4. If a building block is missing, propose a primitive. Ask before building a new pattern or primitive or changing a stock file.

## Layer boundaries

| Layer | Owns |
|---|---|
| [Design tokens](tokens/theme.css) | The stock theme and its [approved overrides](tokens/overrides.css). Keep product styles with the product. |
| [Primitives](primitives/) | Controls, their variants and raw interactive elements. Only primitives import Base UI. |
| [Patterns](patterns/) | Presentational compositions. Patterns may reuse other patterns without circular imports. Screens, routes and the shell supply data and actions. |

Pass layout classes only, such as width, margin and gap. This also applies to plain elements in screens, routes and the shell. Keep semantic HTML where it describes the content. A `form` can lay out its fields with `flex flex-col gap-3.5`. Use primitive props for typography, backgrounds, borders, padding and radius. Keep the SDK, routing and data fetching out of all three layers.

`bun run lint:ui` checks each file against its limits for [components and controls](../../../../lint/ui-ratchet.json) and [classes on product elements](../../../../lint/ui-element-ratchet.json). After removing a violation, run `bun run lint:ui --update` to lower the count.

## Layout and typography

Use [Sign In](../screens/SignIn.tsx) as a reference. Choose the HTML element for its meaning and the props for its appearance. For instance, a small section heading still belongs at level two under a page title.

```tsx
import { Stack } from "@/ui/primitives/layout.tsx";
import { Surface } from "@/ui/primitives/surface.tsx";
import { Heading, Text } from "@/ui/primitives/typography.tsx";

<Surface as="section" aria-labelledby="access" tone="muted" padding={4} radius="xl">
	<Stack gap={1}>
		<Heading id="access" level={2} size="base">Project access</Heading>
		<Text as="p" size="sm" tone="muted">Only invited members can join this project.</Text>
	</Stack>
</Surface>
```

Use [Row](components/row.md) for related items side by side. Use [Label](components/label.md) or [FieldLabel](components/field.md) to name a control. A styled paragraph doesn't provide that association.

## Rules

1. See [Patterns](#patterns) for the options and compositions to use for common tasks.
2. Ask the UI owner before customizing. Say what you checked and why it doesn’t fit.
3. After a yes, record the reason in the component’s **Ours** row, its [custom component entry](#custom-components), or a short comment at the change. A customization without approval and a recorded reason is a defect. Remove it.
4. Some shadcn components are replaced by something else on purpose. Their **Ours** row says **Not used: use <replacement>** with the reason. Use the replacement, never the shadcn component. Replacing one is a customization: ask a human first.
5. Install approved shadcn components from `packages/web` with `bunx shadcn@4.23.0 add <component>`. Keep stock files as the CLI writes them. Add the guide entry and run `bun run check:shadcn --refresh` from the repo root.
6. Use the same pattern for the same task across the app. Name each section for what it controls and put brief help next to what it explains.
7. Use the [design token reference](http://localhost:6006/?path=/story/tokens-reference--colors) to choose colors, typography, spacing, and radius. Use the theme switcher to check both light and dark.
8. Check the whole page in light and dark at wide and narrow widths. Check each element in its relevant states, including hover, keyboard focus, disabled, loading, empty, error, overflow, and scrolling.

## Design tokens

[app.css](../app.css) imports Tailwind, the utilities from `shadcn/tailwind.css`, the app's fonts and then the two theme files in order.

1. [theme.css](tokens/theme.css) is the neutral Base Nova theme from `bunx shadcn@4.23.0 apply nova`, starting at `@custom-variant dark`. Regenerate in a scratch project with the same `components.json` so the CLI cannot overwrite an approved component change.
2. [overrides.css](tokens/overrides.css) holds the changes approved by the UI owner. Override stock names here. The only additional roles are `success` and `warning`.

Bot tints, member names, the member's own bubble, suggestions and slide colors belong to the screens that draw them. The Tailwind check limits palette classes to the approved files and hues. Embedded bot pages still receive the names documented by the file tools through [page-frame.ts](../lib/page-frame.ts).

## Patterns

Open a pattern's Storybook Docs page from the table. It combines component and prop comments with working examples. For new custom components, document the task, when to choose another component and how the parts fit together in JSDoc. Show meaningful states in colocated stories.

| Task | Composition to copy |
|---|---|
| Settings | Use [SettingsPage](http://localhost:6006/?path=/docs/patterns-settings-page--docs) for the page and SettingsGroup for each named section. For a new composition, see [preferences.tsx] for control rows, [account-access.tsx] for text fields and [payments.tsx] for linked rows. |
| List page | Projects, bots, and other record lists use `Card` + `Table` with a `CardTitle` and a labeled small outline button in `CardAction`. Use medium-weight names and muted details so members can scan the rows. [recent-transactions.tsx] |
| Empty page | Use [EmptyState](http://localhost:6006/?path=/docs/patterns-empty-state--docs) with a title, a brief description and an action that gives the member a next step. See the [Empty demo][empty-demo]. |
| Create automation or connector | Open a full-page form from both lists. [Field → Form][field-form] |
| New project dialog | Use [DialogForm](http://localhost:6006/?path=/docs/patterns-dialog-form--docs) with one `FieldGroup`. Stack labels on narrow screens and align label and control columns where they fit. Reuse the [Project Color Picker](components/project-color-picker.md) so creation and settings offer the same project colors. [Dialog → Edit profile][dialog-demo], [Field → Responsive Layout][field-responsive] |
| Confirm a destructive action | Use [DeleteDialog](http://localhost:6006/?path=/docs/patterns-delete-dialog--docs). Name the destructive action and let Cancel take focus. See [Alert Dialog → Destructive][alert-dialog-destructive]. |
| On/off in a row | Put the labeled `Switch` in the row so the setting and its control read together. [preferences.tsx] |
| Failed run | Show a visible error title and short explanation with a labeled “View run” link to the failed run. Use `AlertAction` and check the rendered padding, text weight, and action alignment against Nova. [Alert → Action][alert-action] |
| Model and bot pickers | Use `SelectTrigger` for a short list or `ComboboxInput` for a searchable list. [Field → Select][field-select], [Combobox → Basic][combobox-basic] |
| Search with a shortcut | Put the icon in the start addon and `Kbd` directly in the end addon. [Input Group → Kbd][input-group-kbd] |
| Links and buttons | Use `Button` for actions. For navigation, apply `buttonVariants` to the router’s `Link`. A primitive can accept an unstyled anchor through its `render` prop. Standalone anchors, including ones styled with `buttonVariants`, fail lint. Base UI `Button` applies the button role even with `nativeButton={false}`. [Button → As Link][button-as-link] |

[preferences.tsx]: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/base/blocks/preview-02/cards/preferences.tsx
[account-access.tsx]: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/base/blocks/preview-02/cards/account-access.tsx
[payments.tsx]: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/base/blocks/preview-02/cards/payments.tsx
[recent-transactions.tsx]: https://github.com/shadcn-ui/ui/blob/main/apps/v4/registry/bases/base/blocks/preview-02/cards/recent-transactions.tsx
[empty-demo]: https://ui.shadcn.com/docs/components/base/empty
[field-form]: https://ui.shadcn.com/docs/components/base/field#form
[field-responsive]: https://ui.shadcn.com/docs/components/base/field#responsive-layout
[field-select]: https://ui.shadcn.com/docs/components/base/field#select
[dialog-demo]: https://ui.shadcn.com/docs/components/base/dialog
[alert-dialog-destructive]: https://ui.shadcn.com/docs/components/base/alert-dialog#destructive
[alert-action]: https://ui.shadcn.com/docs/components/base/alert#action
[combobox-basic]: https://ui.shadcn.com/docs/components/base/combobox#basic
[input-group-kbd]: https://ui.shadcn.com/docs/components/base/input-group#kbd
[button-as-link]: https://ui.shadcn.com/docs/components/base/button#as-link

## Approved changes

Each customization a human approved, and why. Anything not listed here or in a component's file is a defect.

| Change | Where | Why |
|---|---|---|
| Rows with one shared border | [List Row](http://localhost:6006/?path=/docs/primitives-list-row--docs) | A row can be a single link, an action, a labeled field or a radio option. An independent control needs a passive row. |
| Back and Add controls | [Page Actions](http://localhost:6006/?path=/docs/primitives-page-actions--docs) | Show text on wide screens and keep the same accessible names on 44px phone controls. |
| Persistent states and check results | [Status](http://localhost:6006/?path=/docs/primitives-status--docs) | Pair the dot with a label and announce the result of a check without moving focus. |
| Edge-to-edge dialogs | [Dialog Panel](http://localhost:6006/?path=/docs/primitives-dialog-panel--docs) | Keep the title and actions in view while the body scrolls above a phone keyboard. |
| Side-by-side dialog actions | [Dialog Choices](http://localhost:6006/?path=/docs/primitives-dialog-choices--docs) | Give the choices equal space along the panel's bottom edge and keep keyboard focus visible inside it. |
| Rubik, JetBrains Mono, and `text-xs` at `0.8125rem` | [overrides.css](tokens/overrides.css) | Keep the app's reading and code fonts. The smallest size is 13px at a 16px root and scales with the browser's font setting. |
| Light `muted-foreground` and `destructive` | [overrides.css](tokens/overrides.css) | Improve text contrast on secondary surfaces and the destructive button's tint. The owner accepts the stock destructive button's lower contrast on hover. |
| `success` and `warning` | [overrides.css](tokens/overrides.css) | Status messages need distinct, legible colors in both themes. |
| `max-h-dialog-body` (50vh) | [layout.css](../screens/layout.css) | shadcn's scrolling dialog body uses `max-h-[50vh]`; our lint bans bracketed values. |
| `w-auto` on `DropdownMenuContent` opened from an icon or short trigger | [Dropdown Menu](components/dropdown-menu.md) | Stock width matches the trigger, so items wrap. |
| One `SidebarGroupAction` per group; faces use `Avatar` size `sm` (24px) | [Sidebar](components/sidebar.md) | Stock group actions share one spot; stock Avatar has no 22px size. |
| A collapsible group's chevron sits beside its name, without `ml-auto` | [Sidebar](components/sidebar.md) | At the far right it draws over the group action. |
| A row's `SidebarMenuAction` uses `showOnHover`; its `SidebarMenuBadge` takes `group-hover/menu-item:hidden group-focus-within/menu-item:hidden` | [Sidebar](components/sidebar.md) | Stock badge and action share the right edge and overlap. |
| `ml-auto` on a `Kbd` shortcut inside a `SidebarMenuButton`, as Search's ⌘K | [Sidebar](components/sidebar.md) | The stock button lays its contents from the left, so the shortcut would sit against the label. |
| `w-sidebar-icon-rail` (`--sidebar-width-icon` + 1px) | [layout.css](../screens/layout.css) | shadcn's nested sidebars (sidebar-09) size the icon sidebar with `w-[calc(var(--sidebar-width-icon)+1px)]`. Our lint bans bracketed values. |
| The sidebar in a [Resizable](components/resizable.md) panel, filling it with `w-full` (and `flex-row overflow-hidden` beside the rail, as sidebar-09's frame has) | [Shell.tsx](../shell/Shell.tsx), [Sidebar.tsx](../shell/Sidebar.tsx) | Members asked to drag the sidebar wider or narrower, and shadcn's Sidebar can't: its `SidebarRail` looks like a resize handle but only folds it. So the panel sets the width, and the sidebar uses `collapsible="none"` with `w-full` in place of stock's `w-(--sidebar-width)`. Folding uses the panel's own collapse, which the header toggle drives. The panel group sets its height to 100% inline, so `SidebarProvider` sets the visible height with `h-visible min-h-0`. This lets `SidebarContent` scroll between Search and the account menu. |
| Icon-rail places use `p-1 [&_svg]:size-auto` on `SidebarMenuButton`, with faces drawn at 24px | [Sidebar](components/sidebar.md) | Bot faces and project tiles are 24px; stock forces icons to 16px, which shrank faces below tiles and pushed tiles off-centre in the highlight. |
| An icon-rail place shows its unread or needs-you dot at the mark's corner, on the `SidebarMenuItem` | [Sidebar](components/sidebar.md) | Stock icon sidebars have no badges; without the dot, what waits in a bot or project is hidden while its own sidebar is open. |
| A bot's or project's row puts its name in a span that cuts it short (bold while something in it is new), and its unread, needs-you and problem marks in an end span with `ml-auto` that never shrinks, inside `SidebarMenuButton` or `SidebarMenuSubButton` | [Sidebar](components/sidebar.md) | Stock only cuts its last part short and has no badge for nested rows; marks follow the name, and a long name squeezed them. |
| A bot's or project's sidebar keeps its own chat list ([OwnerWork](../shell/OwnerWork.tsx)) inside `SidebarContent` | [Sidebar](components/sidebar.md) | Its rows hold two lines (title and time, then who's in the chat and its message count) and a Resolve action on hover. `SidebarMenuButton` is a single 32px line that forces 16px icons, so it can't keep that look; shadcn's own sidebar-09 hand-builds its rich rows too. |
| `min-w-0` on a bot's or project's sidebar, beside the icon rail | [OwnerSidebar](../shell/OwnerSidebar.tsx) | sidebar-09 gives it `flex-1` and the whole `--sidebar-width`. Its rows wrap, but ours cut a long chat title short on one line, which held the sidebar at the whole width, so the rail pushed its right edge, with the search, row shading and Resolve, out of sight. |

## Components

See [Approved changes](#approved-changes) for custom controls and their Storybook guides. The entries below link to existing guides with options, examples and approved changes.

### Forms and input

| Component | What |
|---|---|
| [Calendar](components/calendar.md) | A calendar grid for picking a date or range. |
| [Date Picker](components/date-picker.md) | A date field built with [Calendar](components/calendar.md) and [Popover](components/popover.md). |
| [Field](components/field.md) | A form field that groups controls with labels and help text. |
| [Input](components/input.md) | A single-line form input. |
| [Input Group](components/input-group.md) | An input with space for icons, buttons, or help text. |
| [Input OTP](components/input-otp.md) | A code field with slots and paste support. |
| [Label](components/label.md) | A text label linked to a form control. |
| [Slider](components/slider.md) | A control for picking a value along a track. |
| [Textarea](components/textarea.md) | A multiline text input. |

### Choosing one of several

| Component | What |
|---|---|
| [Checkbox](components/checkbox.md) | A control with checked and unchecked states. |
| [Combobox](components/combobox.md) | An input that suggests options as you type. |
| [Native Select](components/native-select.md) | A styled browser select. |
| [Radio Group](components/radio-group.md) | A visible set of choices where one can be picked. |
| [Select](components/select.md) | A button that opens a list of choices. |
| [Switch](components/switch.md) | An on/off control. |
| [Toggle Group](components/toggle-group.md) | A group of buttons with pressed and unpressed states. |

### Actions

| Component | What |
|---|---|
| [Button](components/button.md) | A control that runs an action. |
| [Button Group](components/button-group.md) | A container that styles related buttons as a group. |
| [Toggle](components/toggle.md) | A button that stays pressed until toggled again. |

### Overlays and dialogs

| Component | What |
|---|---|
| [Alert Dialog](components/alert-dialog.md) | A modal that shows an important message and asks for a response. |
| [Dialog](components/dialog.md) | A modal window for a focused task. |
| [Drawer](components/drawer.md) | A panel that slides in from the edge of the screen. |
| [Hover Card](components/hover-card.md) | A preview opened by hovering over a link. |
| [Popover](components/popover.md) | A small overlay anchored to a trigger. |
| [Sheet](components/sheet.md) | A dialog at the edge of the screen for related content. |
| [Tooltip](components/tooltip.md) | A short hint shown on hover or focus. |

### Menus

| Component | What |
|---|---|
| [Command](components/command.md) | A searchable menu of commands or destinations. |
| [Context Menu](components/context-menu.md) | A menu opened by right-clicking a target. |
| [Dropdown Menu](components/dropdown-menu.md) | A button that opens a menu of actions. |
| [Menubar](components/menubar.md) | An always-visible bar of command menus. |

### Feedback and status

| Component | What |
|---|---|
| [Alert](components/alert.md) | A callout that stays on the page. |
| [Badge](components/badge.md) | A small label for a status, count, or category. |
| [Empty](components/empty.md) | A placeholder for a view with no content. |
| [Progress](components/progress.md) | An indicator of how much of a task is complete. |
| [Skeleton](components/skeleton.md) | A placeholder shaped like content that’s loading. |
| [Sonner](components/sonner.md) | A React component for brief toast notices. |
| [Spinner](components/spinner.md) | An animated loading indicator. |
| [Toast](components/toast.md) | A brief notice that disappears. |

### Lists and layout

| Component | What |
|---|---|
| [Stack](components/stack.md) | Space related items vertically. |
| [Row](components/row.md) | Align related items horizontally with optional wrapping. |
| [Surface](components/surface.md) | Give a region a background, padding, border or radius. |
| [Accordion](components/accordion.md) | Stacked headings that each open a section. |
| [Card](components/card.md) | A container with a header, body, and optional footer. |
| [Collapsible](components/collapsible.md) | A single panel that opens and closes. |
| [Data Table](components/data-table.md) | A guide for composing [Table](components/table.md) with TanStack Table. |
| [Item](components/item.md) | A list row with a title, optional media, description, and actions. |
| [Resizable](components/resizable.md) | A panel layout with draggable, keyboard-operable dividers. |
| [Scroll Area](components/scroll-area.md) | A scrollable region with styled scrollbars. |
| [Separator](components/separator.md) | A divider between pieces of content. |
| [Table](components/table.md) | A responsive layout for rows and columns. |

### Navigation

| Component | What |
|---|---|
| [Breadcrumb](components/breadcrumb.md) | A trail of links showing where the current page sits. |
| [Navigation Menu](components/navigation-menu.md) | A menu of links to site destinations. |
| [Pagination](components/pagination.md) | Controls for moving between pages of results. |
| [Sidebar](components/sidebar.md) | A side panel with configurable sections. |
| [Tabs](components/tabs.md) | Labeled controls that show one panel at a time. |

### Display

| Component | What |
|---|---|
| [Heading](components/heading.md) | A heading whose level is independent of its size. |
| [Text](components/text.md) | An inline phrase or a paragraph with a size, weight and tone. |
| [Aspect Ratio](components/aspect-ratio.md) | A frame that keeps a set width-to-height ratio. |
| [Avatar](components/avatar.md) | An identity image with a fallback. |
| [Carousel](components/carousel.md) | A swipeable series of slides built with Embla. |
| [Chart](components/chart.md) | shadcn's chart pieces, built on Recharts. |
| [Direction](components/direction.md) | A provider that sets the app's reading direction. |
| [Kbd](components/kbd.md) | A label styled as a keyboard key. |
| [Typography](components/typography.md) | Styles for headings, paragraphs, lists, and other text. |

### Custom components

| Component | What |
|---|---|
| [Connector Mark](components/connector-mark.md) | Keep connectors recognizable with brand logos and a fallback when a logo is missing. |
| [Emoji Picker](components/emoji-picker.md) | Find emoji by search or category, reuse recent picks, and choose skin tones. |
| [Emoji Picker Popover](components/emoji-picker-popover.md) | Keep reaction buttons compact and return focus to the trigger after a pick is accepted. |
| [Live Dot](components/live-dot.md) | Make live bot activity easy to spot with a pulse that respects reduced motion. |
| [Meter](components/meter.md) | Give capacity readings meter semantics so assistive technology can announce the current level and range. |
| [Middle Truncated](components/middle-truncated.md) | Keep the file extension visible when the name is too long. |
| [Private Mark](components/private-mark.md) | Show and announce private status beside a name in a compact space. |
| [Project Color Picker](components/project-color-picker.md) | Show the actual project palette and keep the choices consistent in creation and settings. |
| [Spaced Text](components/spaced-text.md) | Separate short details visually and preserve spaces for screen readers and copied text. |
| [useCommittedDraft](components/use-committed-draft.md) | A text draft that commits trimmed changes on blur or Enter in an input. Escape restores the saved value. |
| [useCopy](components/use-copy.md) | Copies text and reports success or failure in the control's label for two seconds. |

## To replace

Custom components to swap for shadcn ones. Not for new code: [list](components/to-replace.md).
