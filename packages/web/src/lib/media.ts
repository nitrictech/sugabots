export { matchesMedia, SIDE_BY_SIDE, useMediaQuery } from "@/ui/primitives/media.ts";

/** Whether the member asks for less motion: no slides, glides or other movement that can be left out. */
export const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** Tailwind's `lg`, from which settings list their sections beside the page rather than as a page of their own. */
export const SETTINGS_BESIDE = "(min-width: 64rem)";

/** Tailwind's `xl`, from which a chat's side panel fits beside it rather than over it. */
export const PANEL_BESIDE = "(min-width: 80rem)";
