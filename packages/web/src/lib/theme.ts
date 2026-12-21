import { useLayoutEffect, useSyncExternalStore } from "react";
import { createSharedStoredValue } from "@/lib/browser-storage.ts";

export type ColorMode = "light" | "dark" | "system";

export const lightThemes = [
	{ value: "paper", label: "Paper" },
	{ value: "oat", label: "Oat" },
	{ value: "pistachio", label: "Pistachio" },
] as const;

export const darkThemes = [
	{ value: "espresso", label: "Espresso" },
	{ value: "pine", label: "Pine" },
	{ value: "dusk", label: "Dusk" },
] as const;

const mode = createSharedStoredValue<ColorMode>("sugabots-theme", (stored) =>
	stored === "dark" || stored === "system" ? stored : "light",
);
const light = createSharedStoredValue(
	"sugabots-light-theme",
	(stored) => lightThemes.find(({ value }) => value === stored)?.value ?? lightThemes[0].value,
);
const dark = createSharedStoredValue(
	"sugabots-dark-theme",
	(stored) => darkThemes.find(({ value }) => value === stored)?.value ?? darkThemes[0].value,
);

/** This browser's preferences, shared across tabs even while Account is closed. */
export function useTheme() {
	return {
		mode: useSyncExternalStore(mode.subscribe, mode.get),
		setMode: mode.set,
		lightTheme: useSyncExternalStore(light.subscribe, light.get),
		setLightTheme: light.set,
		darkTheme: useSyncExternalStore(dark.subscribe, dark.get),
		setDarkTheme: dark.set,
	};
}

/** Follow this browser's preferences for the lifetime of the app. */
export function useStoredTheme() {
	const { mode, lightTheme, darkTheme } = useTheme();
	useLayoutEffect(() => applyTheme({ mode, lightTheme, darkTheme }), [mode, lightTheme, darkTheme]);
}

/** Apply an explicit choice and stop listening for device changes on cleanup. */
export function applyTheme({
	mode,
	lightTheme,
	darkTheme,
}: {
	mode: ColorMode;
	lightTheme: (typeof lightThemes)[number]["value"];
	darkTheme: (typeof darkThemes)[number]["value"];
}) {
	const system = mode === "system" ? window.matchMedia("(prefers-color-scheme: dark)") : undefined;
	const root = document.documentElement;
	function update() {
		const isDark = mode === "dark" || system?.matches === true;
		root.classList.toggle("dark", isDark);
		root.dataset.theme = isDark ? darkTheme : lightTheme;
	}
	update();
	system?.addEventListener("change", update);
	return () => system?.removeEventListener("change", update);
}
