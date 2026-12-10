/** How a server's page in the app window asks the main process, through its preload's `window.sugabotsDesktop`. */
export const serverPageIpc = {
	openLinkedComputer: "server-page:open-linked-computer",
} as const;
