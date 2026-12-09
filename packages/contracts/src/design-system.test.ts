import { expect, it } from "vitest";
import { designSystemFromText } from "./design-system.ts";

const tokens = {
	colors: { ink: "#1234", sky: "rgb(1 2 3 / 40%)", leaf: "hsl(120, 50%, 40%)", paper: "ivory" },
	fonts: { body: '"Source Sans 3", sans-serif' },
	fontSizes: { title: "2em" },
	spacing: { sm: ".5rem" },
	radii: { card: "4px" },
};
const system = { guidelines: "# Colors", tokens };
it("reads markdown guidelines and CSS tokens", () => {
	expect(designSystemFromText(JSON.stringify(system))).toEqual(system);
});
it.each([
	{ colors: { ink: "url(example)" } },
	{ colors: { ink: "notacolor" } },
	{ colors: { ink: "rgb(10%, 20, 30)" } },
	{ colors: { "ink; bad": "red" } },
	{ colors: { ["__proto__"]: "red" } },
	{ fonts: { body: "Arial; color: red" } },
	{ fonts: { body: '"serif}body{"' } },
	{ radii: { card: "var(--radius)" } },
	{ spacing: { sm: "1vh" } },
	{ colors: Object.fromEntries(Array.from({ length: 129 }, (_, i) => [`c${i}`, "red"])) },
])("refuses invalid tokens %j", (change) => {
	expect(() =>
		designSystemFromText(JSON.stringify({ ...system, tokens: { ...tokens, ...change } })),
	).toThrow();
});
