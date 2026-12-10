---
name: ui-components
description: Checks a page or component in packages/web against the UI component guide and fixes misuse. Use before building or changing anything in packages/web, and to review UI.
---

1. Read `packages/web/src/ui/COMPONENTS.md`. Open `packages/web/src/ui/components/<name>.md` for each component the page uses or needs.
2. Check every element: is it the guide's component and option for its job, built like its pattern's shadcn source? Flag any custom component, class, or stock-file change where a listed one fits.
3. Fix misuse with the listed component, option, or pattern. Never customize: if nothing listed fits, stop and ask the human, saying what you checked.
4. Check the page in a browser in every state the guide lists, in dark and light, wide and narrow.
5. Report each misuse, its fix, and what is left for the human. Put the fixes in their own PR, first in the stack.
