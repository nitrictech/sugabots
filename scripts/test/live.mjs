import assert from "node:assert/strict";
import { addParagraph, joinEditor } from "../../packages/server/test/live/editor.ts";
import { eventually } from "./standalone.mjs";

/** Cookie authentication and real binary editor frames through the public gateway. */
export async function checkLiveEditing(origin, projectPath, owner, guest, revoke) {
	const { fileId } = await owner.json(`${projectPath}/files`, { kind: "markdown" }, 201);
	const { host } = new URL(origin);
	const first = await joinEditor(host, fileId, "First", owner.BrowserSocket);
	try {
		const second = await joinEditor(host, fileId, "Second", guest.BrowserSocket);
		try {
			let firstClosed = false;
			let secondClosed = false;
			first.provider.on("disconnect", () => {
				firstClosed = true;
			});
			second.provider.on("disconnect", () => {
				secondClosed = true;
			});
			const text = "Set out at dawn";
			addParagraph(second.document, text);
			await eventually(
				() => first.document.getXmlFragment("default").toString(),
				(value) => value.includes(text),
				"receiving the other editor's change",
			);
			await revoke();
			await eventually(() => secondClosed, Boolean, "revoking only the second editor");
			assert.equal(firstClosed, false);
			addParagraph(first.document, "Meet by the lake");
			await eventually(
				() => !first.provider.hasUnsyncedChanges,
				Boolean,
				"remaining editor still writes",
			);
			assert.equal(firstClosed, false);
		} finally {
			second.leave();
		}
	} finally {
		first.leave();
	}
	console.log("Live editing through the gateway and independent revocation of one editor");
}
