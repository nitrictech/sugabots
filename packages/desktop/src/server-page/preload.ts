import type { DesktopAppBridge } from "@sugabots/contracts/linked-computers";
import { contextBridge, ipcRenderer } from "electron";
import { serverPageIpc } from "./bridge.ts";

const bridge: DesktopAppBridge = {
	openLinkedComputer: (linkedComputerId) =>
		ipcRenderer.invoke(serverPageIpc.openLinkedComputer, linkedComputerId),
};

contextBridge.exposeInMainWorld("sugabotsDesktop", bridge);
