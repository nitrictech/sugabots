import { expect, it } from "vitest";
import { servedArtboard } from "./artboard-html.ts";

it.each(["view", "edit"] as const)("installs prototype link interception in %s mode", (mode) => {
	const html = servedArtboard(
		'<!doctype html><a href="#artboard=Mobile%20ticket">Open ticket</a>',
		mode,
	);
	expect(html).toContain('document.addEventListener("click"');
	expect(html).toContain('parent.postMessage({ type: "artboard:open", name }, "*")');
});
