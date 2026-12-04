import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { rewriteAsStaticSvg } from "./static-svg.ts";

/**
 * SVGs written again as the static artwork a deck keeps, drawn by sharp
 * before and after to show they look the same.
 */

/** Artwork as Inkscape saves it: editor namespaces, metadata, layers, and gradients inheriting stops. */
const INKSCAPE = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<svg width="64" height="64" viewBox="0 0 64 64" version="1.1" id="svg1"
   xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"
   xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd"
   xmlns:xlink="http://www.w3.org/1999/xlink"
   xmlns="http://www.w3.org/2000/svg"
   xmlns:svg="http://www.w3.org/2000/svg"
   xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"
   xmlns:cc="http://creativecommons.org/ns#">
  <sodipodi:namedview id="namedview1" pagecolor="#ffffff" inkscape:zoom="4" />
  <defs id="defs1">
    <linearGradient id="linearGradient1" inkscape:collect="always">
      <stop style="stop-color:#ff6600;stop-opacity:1;" offset="0" id="stop1" />
      <stop style="stop-color:#3366ff;stop-opacity:1" offset="1" id="stop2" />
    </linearGradient>
    <radialGradient inkscape:collect="always" xlink:href="#linearGradient1" id="radialGradient2"
       cx="32" cy="32" r="24" gradientUnits="userSpaceOnUse" />
  </defs>
  <metadata id="metadata1"><rdf:RDF><cc:Work rdf:about=""><dc:title xmlns:dc="http://purl.org/dc/elements/1.1/">Logo</dc:title></cc:Work></rdf:RDF></metadata>
  <g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1" transform="translate(2,2)">
    <rect style="fill:url(#linearGradient1);fill-opacity:1;stroke:#222222;stroke-width:2;-inkscape-stroke:none;paint-order:markers stroke fill"
       id="rect1" width="40" height="28" x="4" y="4" ry="6" inkscape:label="card" />
    <circle style="fill:url(#radialGradient2);opacity:0.9" id="circle1" cx="40" cy="40" r="18"
       sodipodi:nodetypes="cc" />
    <path style="fill:none;stroke:#009933;stroke-width:3;stroke-linecap:round;stroke-dasharray:4, 2"
       d="M 4,56 C 20,40 36,64 58,44" id="path1" inkscape:connector-curvature="0" />
  </g>
</svg>
`;

/** Artwork as Illustrator exports it: a document type, classes in an internal stylesheet, and polygons. */
const ILLUSTRATOR = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg version="1.1" id="Layer_1" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" x="0px" y="0px"
	 width="64px" height="64px" viewBox="0 0 64 64" style="enable-background:new 0 0 64 64;" xml:space="preserve">
<style type="text/css">
<![CDATA[
	.st0{fill:#E30613;}
	.st1{fill:url(#SVGID_1_);stroke:#1D1D1B;stroke-miterlimit:10;}
	#Layer_1 > .st2 { fill: rgb(0 128 96 / 80%); }
]]>
</style>
<g data-name="Shapes">
	<polygon class="st0" points="32,4 60,60 4,60 "/>
	<linearGradient id="SVGID_1_" gradientUnits="userSpaceOnUse" x1="16" y1="32" x2="48" y2="32">
		<stop  offset="0" style="stop-color:#FFED00"/>
		<stop  offset="1" style="stop-color:#009FE3"/>
	</linearGradient>
	<ellipse class="st1" cx="32" cy="40" rx="16" ry="10"/>
</g>
<rect class="st2" x="26" y="20" width="12" height="12"/>
</svg>
`;

/** Artwork as Figma exports it: a clip path, a drop shadow filter, and a symbol drawn twice. */
const FIGMA = `<svg width="64" height="64" viewBox="0 0 64 64" fill="none" xmlns="http://www.w3.org/2000/svg">
<g clip-path="url(#clip0_1_2)">
<g filter="url(#filter0_d_1_2)">
<rect x="8" y="8" width="40" height="40" rx="8" fill="#7C3AED"/>
</g>
<use href="#dot" x="40" y="40"/>
<use href="#dot" x="10" y="44"/>
</g>
<defs>
<symbol id="dot" viewBox="0 0 12 12" width="12" height="12"><circle cx="6" cy="6" r="6" fill="#F59E0B"/></symbol>
<filter id="filter0_d_1_2" x="4" y="6" width="52" height="52" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB">
<feFlood flood-opacity="0" result="BackgroundImageFix"/>
<feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/>
<feOffset dy="2"/>
<feGaussianBlur stdDeviation="2"/>
<feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0"/>
<feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow_1_2"/>
<feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow_1_2" result="shape"/>
</filter>
<clipPath id="clip0_1_2">
<rect width="64" height="64" fill="white"/>
</clipPath>
</defs>
</svg>
`;

/**
 * Artwork carrying all that a browser runs or loads when it opens an SVG as
 * a page of its own, none of which an image runs or loads. Every trace of
 * it says `evil`.
 */
const ACTIVE = `<?xml-stylesheet href="https://evil.example/style.css"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:html="http://www.w3.org/1999/xhtml"
     width="64" height="64" viewBox="0 0 64 64" onload="evil()" xml:base="https://evil.example/">
  <script>evil()</script>
  <script xlink:href="https://evil.example/evil.js"/>
  <html:script>evil()</html:script>
  <html:iframe src="https://evil.example/"/>
  <a href="javascript:evil()" target="_top"><rect width="32" height="32" fill="teal" onclick="evil()" onmouseover="evil()"/></a>
  <a xlink:href="https://evil.example/"><circle cx="48" cy="48" r="12" fill="orange"/></a>
  <use href="https://evil.example/sprite.svg#icon"/>
  <use xlink:href="data:image/svg+xml,%3Csvg onload='evil()'/%3E"/>
  <view id="evil" viewBox="0 0 1 1"/>
</svg>
`;

describe("rewriting an SVG as static artwork", () => {
	it.each([
		{ made: "Inkscape", svg: INKSCAPE },
		{ made: "Illustrator", svg: ILLUSTRATOR },
		{ made: "Figma", svg: FIGMA },
		{
			made: "a chart with a series selector",
			svg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><style>rect[data-series="sales"]{fill:#1361bc}</style><rect data-series="sales" width="16" height="16"/></svg>',
		},
	])("keeps artwork made by $made as it draws, and its own rewrite as it is", async ({ svg }) => {
		const rewritten = rewriteAsStaticSvg(bytes(svg));

		if (!rewritten) throw new Error("The artwork wasn't kept");
		expect(await drawn(rewritten)).toEqual(await drawn(bytes(svg)));
		expect(rewriteAsStaticSvg(rewritten)).toEqual(rewritten);
	});

	it("leaves out everything an image doesn't run or load, drawing the same", async () => {
		const rewritten = rewriteAsStaticSvg(bytes(ACTIVE));

		if (!rewritten) throw new Error("The artwork wasn't kept");
		expect(text(rewritten)).not.toMatch(/evil|target|<a [^>]*href/);
		expect(await drawn(rewritten)).toEqual(await drawn(bytes(ACTIVE)));
	});

	it("keeps text, with its spacing and characters that must be escaped", () => {
		const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 20"><text x="0" y="15" xml:space="preserve" font-family="'Fira Sans', sans-serif">Tom &amp; Jerry &lt;3  <tspan fill="red">"hi"</tspan></text></svg>`;

		expect(text(rewriteAsStaticSvg(bytes(svg)))).toBe(svg);
	});

	it("declares the namespaces an SVG copied out of a web page leaves out", async () => {
		const declared = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="16" height="16"><defs><circle id="c" cx="8" cy="8" r="6" fill="navy"/></defs><use xlink:href="#c"/></svg>`;
		const copied = declared.replace(/ xmlns(:xlink)?="[^"]*"/g, "");

		const rewritten = rewriteAsStaticSvg(bytes(copied));

		if (!rewritten) throw new Error("The artwork wasn't kept");
		expect(await drawn(rewritten)).toEqual(await drawn(bytes(declared)));
	});

	it.each([
		{
			holding: "embedded HTML",
			body: `<foreignObject width="10" height="10"><div xmlns="http://www.w3.org/1999/xhtml">Hi</div></foreignObject>`,
		},
		{
			holding: "an embedded picture",
			body: `<image width="1" height="1" href="data:image/png;base64,iVBORw0KGgo="/>`,
		},
		{
			holding: "animation",
			body: `<rect width="1" height="1"><animate attributeName="fill" to="red" dur="1s"/></rect>`,
		},
		{
			holding: "an address set by animation",
			body: `<a><set attributeName="href" to="javascript:alert(1)"/><rect width="1" height="1"/></a>`,
		},
		{ holding: "an element of no kind it knows", body: `<hatch id="h"/>` },
		{
			holding: "a paint from another file",
			body: `<rect width="1" height="1" fill="url(https://evil.example/paint.svg#g)"/>`,
		},
		{
			holding: "a background loaded by style",
			body: `<rect width="1" height="1" style="fill:red;background:url(https://evil.example/x.png)"/>`,
		},
		{
			holding: "a function that runs script",
			body: `<rect width="1" height="1" style="width:expression(alert(1))"/>`,
		},
		{
			holding: "a CSS escape",
			body: `<rect width="1" height="1" style="fill:\\75rl(https://evil.example/)"/>`,
		},
		{
			holding: "a custom property",
			body: `<rect width="1" height="1" style="--paint:url(https://evil.example/);fill:var(--paint)"/>`,
		},
		{
			holding: "an imported stylesheet",
			body: `<style>@import url(https://evil.example/style.css); rect{fill:red}</style>`,
		},
		{
			holding: "a font from elsewhere",
			body: `<style>@font-face{font-family:x;src:url(https://evil.example/x.woff)}</style>`,
		},
		{ holding: "a comment never closed", body: `<style>rect{fill:red} /* rect{fill:blue}</style>` },
		{ holding: "markup inside a stylesheet", body: `<style><rect/>rect{fill:red}</style>` },
	])("refuses an SVG holding $holding", ({ body }) => {
		expect(rewriteAsStaticSvg(bytes(inSvg(body)))).toBeUndefined();
	});

	it("refuses what isn't well-formed UTF-8 XML with an SVG root", () => {
		const utf16 = Buffer.from(`﻿${inSvg("<rect/>")}`, "utf16le");

		for (const refused of [
			utf16,
			bytes(`<?xml version="1.0" encoding="ISO-8859-1"?>${inSvg("<text>café</text>")}`),
			bytes(inSvg("<g><rect/>")),
			bytes(`<svg xmlns="http://www.w3.org/1999/xhtml"><rect/></svg>`),
			bytes(
				`<html xmlns="http://www.w3.org/1999/xhtml"><svg xmlns="http://www.w3.org/2000/svg"/></html>`,
			),
			bytes(""),
		])
			expect(rewriteAsStaticSvg(refused)).toBeUndefined();
	});

	it("refuses user-defined XML entities", () => {
		const svg = `<!DOCTYPE svg [<!ENTITY label "North">]>${inSvg("<text>&label;</text>")}`;

		expect(rewriteAsStaticSvg(bytes(svg))).toBeUndefined();
	});

	it("counts each use of a group toward the drawing limits and refuses circular references", () => {
		const tiles = `<g id="tiles">${"<rect/>".repeat(35_000)}</g>`;
		const repeated = inSvg(`<defs>${tiles}</defs><use href="#tiles"/><use href="#tiles"/>`);
		const circular = inSvg(`<g id="loop"><use href="#loop"/></g>`);

		expect(rewriteAsStaticSvg(bytes(repeated))).toBeUndefined();
		expect(rewriteAsStaticSvg(bytes(circular))).toBeUndefined();
	});

	it("counts nested groups at the depth where the slide draws them", () => {
		const group = (inside: string) => `${"<g>".repeat(65)}${inside}${"</g>".repeat(65)}`;
		const tile = `<g id="blue-tile">${group("<rect/>")}</g>`;
		const placed = group('<use href="#blue%2Dtile"/>');

		expect(rewriteAsStaticSvg(bytes(inSvg(`<defs>${tile}</defs>${placed}`)))).toBeUndefined();
	});

	it("refuses an SVG nested or numbered past what any artwork takes", () => {
		const nested = inSvg(`${"<g>".repeat(200)}<rect/>${"</g>".repeat(200)}`);
		const numerous = inSvg('<rect width="1" height="1"/>'.repeat(100_001));

		expect(rewriteAsStaticSvg(bytes(nested))).toBeUndefined();
		expect(rewriteAsStaticSvg(bytes(numerous))).toBeUndefined();
	});
});

function bytes(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

function text(svg: Uint8Array | undefined): string | undefined {
	return svg && new TextDecoder().decode(svg);
}

function inSvg(body: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`;
}

/** The pixels sharp draws `svg` as, at 64 pixels square. */
async function drawn(svg: Uint8Array): Promise<Buffer> {
	return sharp(svg).resize(64, 64).ensureAlpha().raw().toBuffer();
}
