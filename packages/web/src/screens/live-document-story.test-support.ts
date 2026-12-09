import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import { MARKDOWN_FILE_KIND, type RichTextFileKind } from "@sugabots/contracts";
import { LIVE_DOCUMENT_CONTENT } from "@sugabots/contracts/live-document";
import type { Node } from "@tiptap/pm/model";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { useEffect, useState } from "react";
import { Doc } from "yjs";
import type { JoinedDocument } from "./live-editor.tsx";

/**
 * A file's live document held in the story itself, holding `content` and
 * joined to no API, as the editor shows a document or deck once it has
 * joined one and before anyone else is in it. Nothing in it reaches an API,
 * so once anything in it changes the editor says it is saving. A markdown
 * file's unless `kind` says otherwise.
 */
export function useHeldLiveDocument(
	fileId: string,
	content: Node,
	kind: RichTextFileKind = MARKDOWN_FILE_KIND,
	readOnly = false,
): JoinedDocument | undefined {
	const [joined, setJoined] = useState<JoinedDocument>();
	useEffect(() => {
		const document = new Doc();
		prosemirrorToYXmlFragment(content, document.getXmlFragment(LIVE_DOCUMENT_CONTENT));
		const socket = new HocuspocusProviderWebsocket({
			url: "wss://api.storybook.test",
			autoConnect: false,
		});
		const provider = new HocuspocusProvider({ name: fileId, document, websocketProvider: socket });
		provider.authorizedScope = readOnly ? "readonly" : "read-write";
		setJoined({ provider, file: { id: fileId, kind }, state: "open", readOnly });
		return () => {
			provider.destroy();
			socket.destroy();
		};
	}, [fileId, content, kind, readOnly]);
	return joined;
}
