export const inspectedProperties = [
	"color",
	"position",
	"transform",
	"background-color",
	"font-size",
	"font-weight",
	"font-style",
	"text-decoration-line",
	"margin",
	"opacity",
	"line-height",
	"letter-spacing",
	"padding",
	"min-width",
	"min-height",
	"max-width",
	"max-height",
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
	// Only this leading script receives the edit key. Page scripts may also post observations.
	const stopMessage = Function.prototype.call.bind(Event.prototype.stopImmediatePropagation);
	const messageData = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data").get);
	const messageSource = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(MessageEvent.prototype, "source").get);
	const host = parent, postToHost = host.postMessage.bind(host), stopRetry = clearInterval.bind(window);
	const nextFrame = requestAnimationFrame.bind(window);
	let editKey;
	let selectedId = null, editing, original, editable, composing = false;
	function draft(done = false) {
		if (!editing) return;
		const text = editing.childElementCount ? editing.innerText : editing.textContent;
		post("draft", { editKey, id: selectedId, text, done });
	}
	function finish() {
		if (!editing) return;
		draft(true);
		cancel();
	}
	function cancel() {
		if (!editing) return;
		const element = editing; editing = null;
		element.textContent = original;
		if (editable === null) element.removeAttribute("contenteditable"); else element.setAttribute("contenteditable", editable);
		composing = false;
	}
	addEventListener("compositionstart", () => { composing = true; }, true);
	addEventListener("compositionend", () => { composing = false; draft(); }, true);
	addEventListener("input", () => { if (!composing) draft(); }, true);
	addEventListener("blur", e => { if (editing && (e.target === editing || e.target === window)) finish(); }, true);
	const instances = new WeakMap();
	const post = (type, fields) => postToHost({ version: 1, ...session, type, ...fields }, "*");
	const target = event => event.target instanceof Element && event.target.closest("[" + marker + "]");
	function measure(element) {
		if (!element?.isConnected) return null;
		if (!instances.has(element)) instances.set(element, ++nextInstance);
		const { x, y, width, height } = element.getBoundingClientRect();
		return { id: Number(element.getAttribute(marker)), instance: instances.get(element), x, y, width, height };
	}
	function geometryOrigin(element, computed) {
		if (!computed || computed.position !== "absolute" || !(element instanceof HTMLElement)) return null;
		const { left, top } = element.style;
		if (![left, top].every(value => /^-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)px$/.test(value))) return null;
		if (left !== computed.left || top !== computed.top) return null;
 const declarations = element.computedStyleMap?.();
		if (!["right", "bottom"].every(key => declarations?.get(key)?.toString() === "auto")) return null;
		for (let node = element; node; node = node.parentElement) {
			const style = getComputedStyle(node);
			if (Number(style.zoom) !== 1) return null;
 if (["transform", "translate", "scale", "rotate"].some(key => style[key] !== "none")) return null;
		}
		return [left, top];
	}
	function sample() {
		frame = 0;
		const selection = measure(selected), hovered = measure(hover);
		const computed = selection && getComputedStyle(selected);
		const styles = computed && properties.map(key => computed.getPropertyValue(key).slice(0, 512));
		const alt = (selected?.getAttribute("alt") ?? "").slice(0, 512);
		const hasText = !!selected &&
			Array.from(selected.childNodes).some(node => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
		const measurement = { geometrySupported: typeof Element.prototype.computedStyleMap === "function", origin: geometryOrigin(selected, computed), hasText, alt, selectedId, selected: selection, hover: hovered, styles };
		const signature = JSON.stringify(measurement);
		if (signature !== previous) post("measurement", measurement);
		previous = signature;
		if (selection || hovered) schedule();
	}
	function schedule() {
		if (!frame && session) frame = nextFrame(sample);
	}
	function layoutChanged() { if (hover || selected) schedule(); }
	new MutationObserver(layoutChanged).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
	addEventListener("resize", layoutChanged);
	addEventListener("scroll", layoutChanged, true);
	function point(type, element, id = element ? Number(element.getAttribute(marker)) : null) {
		if (type === "hover") {
			if (element === hover) return;
			hover = element;
		} else { if (element !== selected) finish(); selected = element; selectedId = id; }
		if (session) post(type, { id, instance: measure(element)?.instance ?? null });
		schedule();
	}
	addEventListener("pointermove", e => point("hover", target(e)), true);
	addEventListener("pointerout", e => { if (!e.relatedTarget) point("hover", null); }, true);
	for (const name of ["pointerdown","pointerup","mousedown","mouseup","click","dblclick","auxclick","contextmenu","submit"]) {
		addEventListener(name, e => {
			if (name === "pointerdown" && e.isTrusted) window.focus();
			if (editing?.isContentEditable && editing.contains(e.target)) { e.stopImmediatePropagation(); return; }
			e.preventDefault();
			e.stopImmediatePropagation();
			if (name === "dblclick" && e.isTrusted && selected && selected === target(e)) post("requestText", { editKey, id: selectedId });
			if (name === "pointerdown" && editing) finish();
			if (name === "click") point("select", target(e));
		}, true);
	}
	addEventListener("keydown", e => {
		if (!session || composing || e.isComposing || e.keyCode === 229) return;
		if (editing && (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey))) {
			e.preventDefault(); e.stopImmediatePropagation();
			if (e.key === "Escape") { cancel(); post("discard", { editKey }); } else finish();
		} else if (e.key === "Escape") post("leave");
		else if (e.key === "Enter" && e.isTrusted && selected && !editing) post("requestText", { editKey, id: selectedId });
	}, true);
	addEventListener("message", e => {
		if (!e.isTrusted || messageSource(e) !== host) return;
		const m = messageData(e);
		if (m?.version !== 1) return;
		if (m.type === "init") {
			stopMessage(e);
			if (session) return;
			editKey = m.editKey;
			session = { session: m.session, artboard: m.artboard, revision: m.revision };
			stopRetry(retry);
			post("attached");
			schedule();
			return;
		}
		if (!session || m.session !== session.session || m.artboard !== session.artboard || m.revision !== session.revision) return;
		if (m.type === "inspect" && Number.isSafeInteger(m.id)) point("select", document.querySelector("[" + marker + '="' + m.id + '"]'), m.id);
		if (m.id === selectedId && selected instanceof HTMLElement && m.type === "beginText" && !editing) {
			editing = selected; original = selected.textContent; editable = selected.getAttribute("contenteditable");
			selected.contentEditable = "plaintext-only"; window.focus(); selected.focus(); draft();
		}
		if (m.type === "cancelText") cancel();
		if (m.type === "clear") { point("select", null); point("hover", null); }
	}, true);
	const retry = setInterval(() => post("ready"), 250);
	post("ready");
})();</script>`;
}
