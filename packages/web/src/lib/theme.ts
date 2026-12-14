import { useCallback, useEffect, useState } from "react";
import { readStored, writeStored } from "@/lib/browser-storage.ts";

export type Theme = "light" | "dark" | "system";

const KEY = "sugabots-theme";
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");

export function useTheme(): [Theme, (next: Theme) => void] {
	const [theme, setThemeState] = useState<Theme>(read);

	useEffect(() => {
		applyTheme(theme);
	}, [theme]);

	const setTheme = useCallback((next: Theme) => {
		setThemeState(next);
		writeStored(KEY, next === "dark" ? null : next);
	}, []);

	return [theme, setTheme];
}

function read(): Theme {
	const stored = readStored(KEY);
	return stored === "light" || stored === "system" ? stored : "dark";
}

/** Keep following the system even when the settings page closes. */
export function applyTheme(theme: Theme = read()): void {
	function update() {
		document.documentElement.classList.toggle(
			"dark",
			theme === "dark" || (theme === "system" && systemTheme.matches),
		);
	}
	systemTheme.onchange = theme === "system" ? update : null;
	update();
}
