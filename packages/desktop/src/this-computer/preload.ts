import { contextBridge, ipcRenderer } from "electron";
import { type ThisComputerBridge, thisComputerIpc } from "./bridge.ts";

const bridge: ThisComputerBridge = {
	state: () => ipcRenderer.invoke(thisComputerIpc.state),
	onChange: (listener) => {
		ipcRenderer.on(thisComputerIpc.changed, () => listener());
	},
	addMcpServer: (serverId, address) =>
		ipcRenderer.invoke(thisComputerIpc.addMcpServer, serverId, address),
	signInToMcpServer: (serverId, handle) =>
		ipcRenderer.invoke(thisComputerIpc.signInToMcpServer, serverId, handle),
	removeMcpServer: (serverId, handle) =>
		ipcRenderer.invoke(thisComputerIpc.removeMcpServer, serverId, handle),
	linkAgain: (serverId) => ipcRenderer.invoke(thisComputerIpc.linkAgain, serverId),
};

contextBridge.exposeInMainWorld("thisComputer", bridge);
