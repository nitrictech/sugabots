import { contextBridge, ipcRenderer } from "electron";
import { type ThisComputerBridge, thisComputerIpc } from "./bridge.ts";

const bridge: ThisComputerBridge = {
	state: () => ipcRenderer.invoke(thisComputerIpc.state),
	onChange: (listener) => {
		ipcRenderer.on(thisComputerIpc.changed, () => listener());
	},
	addMcpServer: (memberKey, address) =>
		ipcRenderer.invoke(thisComputerIpc.addMcpServer, memberKey, address),
	signInToMcpServer: (memberKey, handle) =>
		ipcRenderer.invoke(thisComputerIpc.signInToMcpServer, memberKey, handle),
	removeMcpServer: (memberKey, handle) =>
		ipcRenderer.invoke(thisComputerIpc.removeMcpServer, memberKey, handle),
	linkAgain: (memberKey) => ipcRenderer.invoke(thisComputerIpc.linkAgain, memberKey),
	addTrustedFolder: (memberKey) => ipcRenderer.invoke(thisComputerIpc.addTrustedFolder, memberKey),
	removeTrustedFolder: (memberKey, folder) =>
		ipcRenderer.invoke(thisComputerIpc.removeTrustedFolder, memberKey, folder),
};

contextBridge.exposeInMainWorld("thisComputer", bridge);
