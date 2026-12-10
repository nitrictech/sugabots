import { contextBridge, ipcRenderer } from "electron";
import { type ThisComputerBridge, type ThisComputerHandlers, thisComputerIpc } from "./bridge.ts";

function invoke<Name extends Exclude<keyof ThisComputerHandlers, typeof thisComputerIpc.back>>(
	name: Name,
	...args: Parameters<ThisComputerHandlers[Name]>
): ReturnType<ThisComputerHandlers[Name]> {
	return ipcRenderer.invoke(name, ...args) as ReturnType<ThisComputerHandlers[Name]>;
}

const bridge: ThisComputerBridge = {
	state: () => invoke(thisComputerIpc.state),
	onChange: (listener) => {
		ipcRenderer.on(thisComputerIpc.changed, () => listener());
	},
	onShowAccount: (listener) => {
		ipcRenderer.on(thisComputerIpc.showAccount, (_event, memberKey: string) => listener(memberKey));
	},
	back: () => ipcRenderer.send(thisComputerIpc.back),
	addMcpServer: (input) => invoke(thisComputerIpc.addMcpServer, input),
	signInToMcpServer: (input) => invoke(thisComputerIpc.signInToMcpServer, input),
	removeMcpServer: (input) => invoke(thisComputerIpc.removeMcpServer, input),
	linkAgain: (input) => invoke(thisComputerIpc.linkAgain, input),
	addTrustedFolder: (input) => invoke(thisComputerIpc.addTrustedFolder, input),
	removeTrustedFolder: (input) => invoke(thisComputerIpc.removeTrustedFolder, input),
};

contextBridge.exposeInMainWorld("thisComputer", bridge);
