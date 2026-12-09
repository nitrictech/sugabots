import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { servedArtboard } from "./artboard-html.ts";

it.each(["view", "edit"] as const)("installs prototype link interception in %s mode", (mode) => {
	const html = servedArtboard(
		'<!doctype html><a href="#artboard=Mobile%20ticket">Open ticket</a>',
		mode,
	);
	expect(html).toContain('event.data?.type !== "artboard:props"');
	expect(html).toContain('document.addEventListener("click"');
	expect(html).toContain('parent.postMessage({ type: "artboard:open", name }, "*")');
});

it("previews only declared values from the artboard's parent", () => {
	const document = Object.assign(new EventTarget(), {
		querySelectorAll: () => [
			{ namespaceURI: "http://www.w3.org/2000/svg", textContent: "{}" },
			{
				namespaceURI: "http://www.w3.org/1999/xhtml",
				textContent: JSON.stringify({
					spacing: { type: "number", min: 0, max: 1, step: 0.1, default: 0.1 },
					title: { type: "text", default: "Hello" },
				}),
			},
		],
	});
	const window = Object.assign(new EventTarget(), { parent: {} });
	let props: Record<string, unknown> = {};
	const Alpine = {
		store(_name: string, value?: typeof props) {
			if (value) props = value;
			return props;
		},
	};
	const prelude = servedArtboard("<p>Hello</p>").match(/<script>([\s\S]*?)<\/script>/)?.[1];
	if (!prelude) throw new Error("Missing artboard runtime");
	runInNewContext(prelude, { document, window, Alpine });
	document.dispatchEvent(new Event("alpine:init"));
	function preview(source: object, values: object) {
		window.dispatchEvent(
			Object.assign(new Event("message"), { source, data: { type: "artboard:props", values } }),
		);
	}
	preview({}, { spacing: 0.2 });
	preview(window.parent, { spacing: 0.25, title: true, other: 0 });
	expect(props).toEqual({ spacing: 0.1, title: "Hello" });
	preview(window.parent, { spacing: 0.3, title: "Welcome" });
	expect(props).toEqual({ spacing: 0.3, title: "Welcome" });
});
