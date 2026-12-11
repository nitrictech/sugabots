import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { SIDEBAR_COOKIE } from "@/lib/sidebar-open.tsx";

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	localStorage.clear();
	// shadcn's sidebar remembers whether it is open in a cookie, which outlives a test as storage would.
	// biome-ignore lint/suspicious/noDocumentCookie: shadcn's sidebar keeps its open state in this cookie, and the test document has no Cookie Store.
	document.cookie = `${SIDEBAR_COOKIE}=; max-age=0; path=/`;
	sessionStorage.clear();
	vi.resetAllMocks();
});

/*
 * The router loads each screen lazily, so the first test in a file waits for
 * its screen's code to be compiled before anything appears. On a busy CI
 * runner that takes longer than Testing Library's default second. This stays
 * under the web tests' limit per test, in the root vitest.config.ts, so a real
 * miss fails saying what it could not find.
 */
configure({ asyncUtilTimeout: 4_000 });

/*
 * What jsdom does not have and Base UI needs.
 *
 * Mostly measurement: the primitives ask how big something is, and where the
 * pointer is, before deciding how to draw it — and jsdom says everything is
 * zero by zero and has no pointer capture at all. Without these a select or a
 * menu never opens, which reads as a bug in the component rather than in the
 * environment.
 */

if (!("ResizeObserver" in globalThis)) {
	globalThis.ResizeObserver = class {
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	} as unknown as typeof ResizeObserver;
}

if (!("IntersectionObserver" in globalThis)) {
	globalThis.IntersectionObserver = class {
		observe(): void {}
		unobserve(): void {}
		disconnect(): void {}
	} as unknown as typeof IntersectionObserver;
}

if (!("DOMRect" in globalThis)) {
	globalThis.DOMRect = class {
		constructor(
			public x = 0,
			public y = 0,
			public width = 0,
			public height = 0,
		) {}
		get top() {
			return this.y;
		}
		get left() {
			return this.x;
		}
		get right() {
			return this.x + this.width;
		}
		get bottom() {
			return this.y + this.height;
		}
		toJSON() {
			return this;
		}
	} as unknown as typeof DOMRect;
}

/*
 * The router restores scroll position on navigation, which jsdom has no
 * implementation for and complains about once per route change. The complaint
 * is noise, not a finding.
 */
window.scrollTo = () => {};
if (!Element.prototype.scrollTo) {
	Element.prototype.scrollTo = () => {};
}

/*
 * Pointer capture, which the select uses to decide whether a press became
 * a drag. jsdom implements the events but not the capture API.
 */
if (!Element.prototype.hasPointerCapture) {
	Element.prototype.hasPointerCapture = () => false;
	Element.prototype.setPointerCapture = () => {};
	Element.prototype.releasePointerCapture = () => {};
}

// The boxes of a stretch of text, which a text editor measures to place its menus against the selection.
if (!Range.prototype.getClientRects) {
	Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
	Range.prototype.getBoundingClientRect = () => new DOMRect();
}

// An open listbox scrolls its selected option into view.
if (!Element.prototype.scrollIntoView) {
	Element.prototype.scrollIntoView = () => {};
}

// The scroll area waits for the viewport's animations before measuring it.
if (!Element.prototype.getAnimations) {
	Element.prototype.getAnimations = () => [];
}

/*
 * Media queries, which jsdom does not evaluate. None matches, so a test sees
 * the phone's layout choices unless it says otherwise.
 */
if (!window.matchMedia) {
	window.matchMedia = (query: string) =>
		({
			matches: false,
			media: query,
			onchange: null,
			addEventListener: () => {},
			removeEventListener: () => {},
			addListener: () => {},
			removeListener: () => {},
			dispatchEvent: () => false,
		}) as MediaQueryList;
}
