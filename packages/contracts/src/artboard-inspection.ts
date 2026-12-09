export const inspectedProperties = [
	"color",
	"background-color",
	"font-size",
	"font-weight",
	"line-height",
	"letter-spacing",
	"padding",
	"gap",
	"border-radius",
	"width",
	"height",
	"text-align",
	"display",
] as const;

/** Runs before the artboard's handlers. Its frame's window has an opaque origin. */
export function inspectionScript(marker: string) {
	return `<script>(() => {
	const marker = ${JSON.stringify(marker)}, properties = ${JSON.stringify(inspectedProperties)};
	let session, hover, selected, frame, previous, nextInstance = 0;
 let selectedId = null;
	const instances = new WeakMap();
	const post = (type, fields) => parent.postMessage({ version: 1, ...session, type, ...fields }, "*");
	const target = event => event.target instanceof Element && event.target.closest("[" + marker + "]");
	function measure(element) {
		if (!element?.isConnected) return null;
		if (!instances.has(element)) instances.set(element, ++nextInstance);
		const { x, y, width, height } = element.getBoundingClientRect();
		return { id: Number(element.getAttribute(marker)), instance: instances.get(element), x, y, width, height };
	}
	function sample() {
		frame = 0;
		const selection = measure(selected), hovered = measure(hover);
		const computed = selection && getComputedStyle(selected);
		const styles = computed && properties.map(key => computed.getPropertyValue(key).slice(0, 512));
		const measurement = { selectedId, selected: selection, hover: hovered, styles };
		const signature = JSON.stringify(measurement);
		if (signature !== previous) post("measurement", measurement);
		previous = signature;
		if (selection || hovered) schedule();
	}
	function schedule() {
		if (!frame && session) frame = requestAnimationFrame(sample);
	}
	function layoutChanged() { if (hover || selected) schedule(); }
	new MutationObserver(layoutChanged).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
	addEventListener("resize", layoutChanged);
	addEventListener("scroll", layoutChanged, true);
	function point(type, element, id = element ? Number(element.getAttribute(marker)) : null) {
		if (type === "hover") {
			if (element === hover) return;
			hover = element;
		} else { selected = element; selectedId = id; }
		if (session) post(type, { id, instance: measure(element)?.instance ?? null });
		schedule();
	}
	addEventListener("pointermove", e => point("hover", target(e)), true);
	addEventListener("pointerout", e => { if (!e.relatedTarget) point("hover", null); }, true);
	for (const name of ["pointerdown","pointerup","mousedown","mouseup","click","dblclick","auxclick","contextmenu","submit"]) {
		addEventListener(name, e => {
			e.preventDefault();
			e.stopImmediatePropagation();
			if (name === "click") point("select", target(e));
		}, true);
	}
	addEventListener("keydown", e => { if (e.key === "Escape" && session) post("leave"); }, true);
	addEventListener("message", e => {
		const m = e.data;
		if (e.source !== parent || m?.version !== 1) return;
		if (m.type === "init" && !session) {
			session = { session: m.session, artboard: m.artboard, revision: m.revision };
			clearInterval(retry);
			post("attached");
			schedule();
			return;
		}
		if (!session || m.session !== session.session || m.artboard !== session.artboard || m.revision !== session.revision) return;
		if (m.type === "inspect" && Number.isSafeInteger(m.id)) point("select", document.querySelector("[" + marker + '="' + m.id + '"]'), m.id);
		if (m.type === "clear") { point("select", null); point("hover", null); }
	});
	const retry = setInterval(() => post("ready"), 250);
	post("ready");
})();</script>`;
}
