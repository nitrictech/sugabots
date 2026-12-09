import { type Board, textOfBoard } from "@sugabots/contracts/boards";
import { PAGE_CONTENT_POLICY, withLeadingTags } from "@sugabots/contracts/file-pages";
import { slugify } from "@sugabots/contracts/projects";
import { Effect } from "effect";
import JSZip from "jszip";
import type { BlobStore } from "../../blob-store/blob-store.ts";
import { readArtboardHtml, servedArtboard } from "../boards/artboard-html.ts";

export const boardZip = (
	blobs: BlobStore.Interface,
	file: { id: string; title: string },
	board: Board,
	designSystemStyle: string,
) =>
	Effect.gen(function* () {
		const zip = new JSZip();
		const used = new Set<string>();
		const links = new Map<string, string>();
		const artboards = board.artboards.map((artboard) => {
			let base = slugify(artboard.name) || "artboard";
			if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(base)) base = `artboard-${base}`;
			let slug = base;
			for (let number = 2; used.has(slug); number++) slug = `${base}-${number}`;
			used.add(slug);
			const filename = `${slug}.html`;
			if (!links.has(artboard.name)) links.set(artboard.name, `./${filename}`);
			return { ...artboard, filename };
		});
		for (const { id, filename } of artboards) links.set(id, `./${filename}`);
		zip.file("board.json", textOfBoard(board));
		zip.file("index.html", gallery(file.title, artboards));
		for (const { filename, revision } of artboards) {
			const html = yield* readArtboardHtml(blobs, file.id, revision);
			zip.file(
				`artboards/${filename}`,
				withLeadingTags(servedArtboard(html, "view", links, designSystemStyle), policyMeta()),
				{ createFolders: false },
			);
		}
		return yield* Effect.promise(() =>
			zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
		);
	});

const OFFLINE_POLICY = `${PAGE_CONTENT_POLICY.replace(" https://cdn.jsdelivr.net", "")}; base-uri 'none'`;

const policyMeta = (extra = "") =>
	`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${OFFLINE_POLICY}${extra}">`;

const escapeHtml = (text: string) =>
	text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

function gallery(
	title: string,
	artboards: readonly (Board["artboards"][number] & { filename: string })[],
) {
	const left = Math.min(...artboards.map(({ x }) => x));
	const top = Math.min(...artboards.map(({ y }) => y));
	const scale = 0.5;
	const previews = artboards.map(({ name, filename, x, y, width, height }) => {
		const label = escapeHtml(name);
		const path = `artboards/${filename}`;
		return `<a href="${path}" style="left:${(x - left) * scale}px;top:${(y - top) * scale}px;width:${width * scale}px;height:${height * scale}px">
<iframe src="${path}" title="${label}" sandbox="allow-scripts" loading="lazy" tabindex="-1" aria-hidden="true" style="width:${width}px;height:${height}px;transform:scale(${scale})"></iframe>
<span>${label}</span></a>`;
	});
	const heading = escapeHtml(title);
	return `<!doctype html>
<html lang="en"><head>${policyMeta("; frame-src file:")}
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${heading}</title>
<style>
body { margin: 24px; font: 16px system-ui; color: #222; background: #f4f4f5; }
main { position: relative; }
a { position: absolute; overflow: hidden; background: white; outline: 1px solid #aaa; }
a:focus-visible { z-index: 1; outline: 3px solid #2457d6; }
iframe { display: block; border: 0; transform-origin: top left; pointer-events: none; }
span { position: absolute; inset: auto 0 0; padding: 2px 6px; background: #222; color: white; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
</style></head>
<body><h1>${heading}</h1><main>${previews.join("\n") || "<p>No artboards yet.</p>"}</main></body></html>`;
}
