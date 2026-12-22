import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { type LiveEditorBuiltFor, liveEditorQuerySchema } from "@sugabots/contracts";
import { LIVE_DOCUMENT_SCHEMA } from "@sugabots/contracts/live-document";
import { Schema } from "effect";
import { Doc, XmlElement, XmlText } from "yjs";

export const documentEditor = { schema: LIVE_DOCUMENT_SCHEMA, kind: "markdown" } as const;

export function liveAddress(host: string, fileId: string, builtFor: LiveEditorBuiltFor) {
	const query = new URLSearchParams(Schema.encodeSync(liveEditorQuerySchema)(builtFor));
	return `ws://${host}/api/files/${fileId}/live?${query}`;
}

/** The web app's sync client. The caller signs the socket in, either with
 * a fixture's bearer token or through the gateway with real cookies. */
export async function joinEditor(
	host: string,
	fileId: string,
	name: string,
	browserSocket: typeof WebSocket,
	builtFor: LiveEditorBuiltFor = documentEditor,
) {
	const socket = new HocuspocusProviderWebsocket({
		url: liveAddress(host, fileId, builtFor),
		WebSocketPolyfill: browserSocket,
	});
	const provider = new HocuspocusProvider({
		name: fileId,
		document: new Doc(),
		websocketProvider: socket,
	});
	function leave() {
		provider.destroy();
		socket.destroy();
	}
	try {
		await new Promise<void>((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error("The editor did not sync")), 10_000);
			provider.on("synced", () => {
				clearTimeout(timer);
				resolve();
			});
			// A provider handed its socket neither starts listening to it nor closes it by itself.
			provider.attach();
		});
		provider.setAwarenessField("user", { name });
		return { provider, socket, document: provider.document, leave };
	} catch (error) {
		leave();
		throw error;
	}
}

export function addParagraph(document: Doc, text: string) {
	const block = new XmlElement("paragraph");
	const words = new XmlText();
	words.insert(0, text);
	block.insert(0, [words]);
	document.getXmlFragment("default").push([block]);
}
