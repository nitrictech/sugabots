import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { inspectionScript } from "@sugabots/contracts/artboard-inspection";
import { acceptsPropertyValue } from "@sugabots/contracts/artboard-properties";
import { indexArtboard, markedHtml } from "@sugabots/contracts/artboard-source";
import { type ArtboardMode, artboardLinkRuntime } from "@sugabots/contracts/boards";
import { ResourceHidden } from "@sugabots/contracts/errors/proofs";
import { withLeadingTags } from "@sugabots/contracts/file-pages";
import { Effect, Stream } from "effect";
import { BlobStore } from "../../blob-store/blob-store.ts";

/** Under the file's folder, which goes when the file does. */
export const artboardKey = (fileId: string, revision: string) =>
	BlobStore.key("files", fileId, "artboards", revision);

/** Keeps a leading byte order mark, which `Stream.decodeText` drops, as it is part of what was hashed. */
const KEPT_HTML = new TextDecoder("utf-8", { ignoreBOM: true });

/** The HTML kept under `revision`, byte for byte, so it hashes to `revision` again. */
export const readArtboardHtml = (blobs: BlobStore.Interface, fileId: string, revision: string) =>
	Effect.gen(function* () {
		const blob = yield* blobs.get(artboardKey(fileId, revision));
		return KEPT_HTML.decode(yield* Stream.mkUint8Array(blob.stream));
	}).pipe(
		Effect.catchTags({
			BlobStoreUnavailable: Effect.die,
			BlobStoreRejected: Effect.die,
			BlobNotFound: () => Effect.fail(new ResourceHidden({ resource: "file" })),
		}),
	);

const alpine = readFileSync(
	createRequire(import.meta.url).resolve("@alpinejs/csp/dist/cdn.min.js"),
	"utf8",
);
// Wait for the artboard to register its own alpine:init listeners before Alpine starts.
const runtime = (prototypeLinks: ReadonlyMap<string, string>) => `<script>
${artboardLinkRuntime(prototypeLinks)}
document.addEventListener("alpine:init", () => {
	let props = {};
	try {
		const block = Array.from(document.querySelectorAll('script[type="application/json"][data-artboard-props]')).find(node => node.namespaceURI === 'http://www.w3.org/1999/xhtml');
		if (block) {
			const definitions = JSON.parse(block.textContent);
			if (definitions && typeof definitions === "object" && !Array.isArray(definitions)) {
				const fields = Object.entries(definitions);
				if (fields.every(([, field]) => field && Object.hasOwn(field, "default"))) {
					window.addEventListener("message", (event) => {
						const values = event.data?.values;
						if (event.source !== window.parent || event.data?.type !== "artboard:props" || !values || typeof values !== "object" || Array.isArray(values)) return;
						const accepts = ${acceptsPropertyValue.toString()};
						for (const [name, value] of Object.entries(values)) {
							if (Object.hasOwn(definitions, name) && Object.hasOwn(props, name) && accepts(definitions[name], value)) Alpine.store("props")[name] = value;
						}
					});
					props = Object.fromEntries(fields.map(([name, field]) => [name, field.default]));
				}
			}
		}
	} catch {}
	Alpine.store("props", props);
});
document.addEventListener("DOMContentLoaded", () => {
${alpine}
}, { once: true });
</script>`;

export function servedArtboard(
	html: string,
	mode?: ArtboardMode,
	prototypeLinks: ReadonlyMap<string, string> = new Map(),
	designSystemStyle = "",
) {
	const prelude = designSystemStyle + runtime(prototypeLinks);
	if (mode === "edit") {
		const marked = markedHtml(html, indexArtboard(html));
		return withLeadingTags(marked.html, prelude + inspectionScript(marked.markerName));
	}
	return withLeadingTags(html, prelude);
}
