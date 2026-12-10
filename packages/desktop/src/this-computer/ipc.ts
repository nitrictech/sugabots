import type { WebContents } from "electron";
import { type ThisComputerHandlers, thisComputerIpc } from "./bridge.ts";

export function serveThisComputerIpc(
	ipc: WebContents["ipc"],
	handlers: ThisComputerHandlers,
): void {
	const { [thisComputerIpc.back]: back, ...requests } = handlers;
	ipc.on(thisComputerIpc.back, () => back());
	for (const [name, handle] of Object.entries(requests)) {
		// Electron deserializes the payload. Each handler checks the values it uses.
		ipc.handle(name, (_event, payload) => handle(payload));
	}
}
