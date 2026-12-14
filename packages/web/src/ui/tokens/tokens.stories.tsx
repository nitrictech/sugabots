import { useState } from "react";
import defaultTheme from "tailwindcss/defaultTheme";
import scales from "tailwindcss/theme.css?raw";
import preview from "#storybook/preview";
import overrides from "./overrides.css?raw";
import theme from "./theme.css?raw";

const meta = preview.meta({
	title: "Tokens/Reference",
	tags: ["ai-generated"],
});

// Read declarations in import order. The compiled CSS omits scale steps no screen uses yet.
function declarations(css: string, pattern: RegExp) {
	const values = new Map<string, string>();
	for (const [, name, value] of css.matchAll(pattern)) {
		if (name && value) values.set(name, value);
	}
	return Array.from(values);
}

const colors = declarations(theme + overrides, /--color-([\w-]+):\s*([^;]+);/g);
const sizes = declarations(scales + overrides, /--text-(\w+):\s*([^;]+);/g);
const radii = declarations(scales + theme + overrides, /--radius-(\w+):\s*([^;]+);/g);

/** Switch the theme in the toolbar to see the same roles in light and dark. */
export const Colors = meta.story({
	render: () => (
		<ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
			{colors.map(([name, backgroundColor]) => (
				<li key={name} className="flex items-center gap-3">
					<span className="size-10 shrink-0 rounded-lg border" style={{ backgroundColor }} />
					<code className="text-xs">{name}</code>
				</li>
			))}
		</ul>
	),
});

/** Compare the reading and code fonts at each size using the browser's root font size. */
export const Typography = meta.story({
	render: () => {
		const pixelsPerRem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
		return (
			<ul className="divide-y">
				{sizes.map(([name, fontSize]) => (
					<li key={name} className="flex flex-wrap items-center gap-4 py-2">
						<code className="grid w-36 shrink-0 text-xs">
							text-{name}
							<span className="text-muted-foreground">
								{fontSize} ({Number.parseFloat(fontSize) * pixelsPerRem}px)
							</span>
						</code>
						<span className="leading-none" style={{ fontSize }}>
							Aa
						</span>
						<code className="leading-none" style={{ fontSize }}>
							01
						</code>
					</li>
				))}
			</ul>
		);
	},
});

/** Use the same spacing steps for gaps, padding, and margins. */
export const Spacing = meta.story({
	render: () => {
		const root = getComputedStyle(document.documentElement);
		const unit = root.getPropertyValue("--spacing").trim();
		const remPerStep = Number.parseFloat(unit);
		const pixelsPerStep = remPerStep * Number.parseFloat(root.fontSize);
		const steps = Object.keys(defaultTheme.spacing)
			.map((step) => ({
				step,
				width: step === "px" ? "1px" : `${Number(step) * remPerStep}rem`,
				pixels: step === "px" ? 1 : Number(step) * pixelsPerStep,
			}))
			.sort((a, b) => a.pixels - b.pixels);

		return (
			<div className="max-w-5xl space-y-4">
				<div className="space-y-1 text-sm">
					<p>
						The base token <code>--spacing</code> is{" "}
						<code>
							{unit} ({pixelsPerStep}px)
						</code>
						.
					</p>
					<p>
						Each number multiplies that unit. For example, <code>gap-4</code> puts four units (
						{4 * pixelsPerStep}px) between items. The <code>px</code> suffix always means 1px.
					</p>
				</div>
				<div className="overflow-x-auto">
					<table className="w-full text-left text-xs">
						<thead className="text-muted-foreground">
							<tr>
								{["Step", "Gap", "Padding", "Margin", "Size", "Preview"].map((label) => (
									<th key={label} scope="col" className="pb-2 pr-3">
										{label}
									</th>
								))}
							</tr>
						</thead>
						<tbody className="divide-y border-t font-mono">
							{steps.map(({ step, width, pixels }) => (
								<tr key={step}>
									<th scope="row" className="py-2 pr-3 font-medium">
										{step}
									</th>
									<td className="pr-3 whitespace-nowrap">gap-{step}</td>
									<td className="pr-3 whitespace-nowrap">p-{step}</td>
									<td className="pr-3 whitespace-nowrap">m-{step}</td>
									<td className="pr-3 whitespace-nowrap">
										{width}
										{step !== "px" && <span className="text-muted-foreground"> ({pixels}px)</span>}
									</td>
									<td>
										<div className="h-3 rounded-sm bg-primary" style={{ width }} />
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			</div>
		);
	},
});

function RadiusSample({ name, borderRadius }: { name: string; borderRadius: string }) {
	const [size, setSize] = useState("");

	// Let the browser resolve the theme's calc() expressions on the preview itself.
	function measure(sample: HTMLSpanElement | null) {
		if (!sample) return;
		const pixels = getComputedStyle(sample).borderTopLeftRadius;
		const pixelsPerRem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
		setSize(`${Number.parseFloat(pixels) / pixelsPerRem}rem (${pixels})`);
	}

	return (
		<li className="grid justify-items-center gap-2 text-center">
			<span
				ref={measure}
				className="size-24 border border-primary bg-muted"
				style={{ borderRadius }}
			/>
			<code className="grid text-xs">
				rounded-{name}
				<span className="text-muted-foreground">{size}</span>
			</code>
		</li>
	);
}

/** Compare the corner radii available to primitives. */
export const Radius = meta.story({
	render: () => (
		<ul className="flex flex-wrap gap-6">
			{radii.map(([name, borderRadius]) => (
				<RadiusSample key={name} name={name} borderRadius={borderRadius} />
			))}
		</ul>
	),
});
