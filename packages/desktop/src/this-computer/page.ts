import "@fontsource-variable/rubik";
import "../page.css";
import { element } from "../element.ts";
import type { LocalMcpServerSummary } from "../local-mcp-servers.ts";
import type {
	CommandsSummary,
	LinkState,
	SignedInAccount,
	ThisComputerBridge,
	ThisComputerState,
} from "./bridge.ts";

declare global {
	interface Window {
		readonly thisComputer: ThisComputerBridge;
	}
}

const LINK_STATUS_TEXT: Record<LinkState, string> = {
	online: "Online",
	connecting: "Offline, connecting…",
	signedOut: "Offline: signed out",
	replaced: "Offline: another link to this computer took over",
	removed: "This computer was removed from your computers.",
	refused: "Offline: the server refused to link this computer.",
};

const accountsList = element("#accounts", HTMLDivElement);
const empty = element("#empty", HTMLParagraphElement);

/** Each account's form for adding an MCP server, kept across renders so typing isn't lost. */
const addForms = new Map<string, HTMLFormElement>();

async function render(): Promise<void> {
	const state: ThisComputerState = await window.thisComputer.state();
	empty.hidden = state.accounts.length > 0;
	accountsList.replaceChildren(
		...state.accounts.map((account) => accountSection(account, state.commands)),
	);
}

function accountSection(account: SignedInAccount, commands: CommandsSummary): HTMLElement {
	const section = document.createElement("section");
	section.className = "account";
	const status = paragraph(LINK_STATUS_TEXT[account.link], `link-status ${account.link}`);
	section.append(heading(account.label), status);
	if (account.link === "removed" || account.link === "refused") {
		const label = account.link === "removed" ? "Link it again" : "Try again";
		const linkAgain = button(label, () => {
			linkAgain.disabled = true;
			void window.thisComputer.linkAgain(account.memberKey);
		});
		section.append(linkAgain);
		if (account.link === "removed") return section;
	}
	const servers = document.createElement("ul");
	servers.className = "mcp-servers";
	servers.append(...account.mcpServers.map((server) => mcpServerItem(account.memberKey, server)));
	section.append(servers, addForm(account.memberKey), trustedFoldersList(account, commands));
	return section;
}

/** The folders the member trusts the app's own tools with, and how commands there are confined. */
function trustedFoldersList(account: SignedInAccount, commands: CommandsSummary): HTMLElement {
	const part = document.createElement("div");
	part.className = "trusted-folders";
	const folders = document.createElement("ul");
	folders.className = "mcp-servers";
	for (const folder of account.trustedFolders) {
		const item = document.createElement("li");
		const remove = button("Remove", () => {
			remove.disabled = true;
			void window.thisComputer.removeTrustedFolder(account.memberKey, folder.path);
		});
		remove.classList.add("secondary");
		const actions = document.createElement("div");
		actions.className = "row";
		actions.append(remove);
		item.append(paragraph(folder.path, "name"));
		if (folder.changed) {
			const changed =
				"Moved or replaced since you trusted it, so your bots can't use it. Trust it again to use what's there now.";
			item.append(paragraph(changed, "error"));
		}
		item.append(actions);
		folders.append(item);
	}
	const intro =
		account.trustedFolders.length === 0
			? "Trust a folder to let your personal bots run commands and read and write files in it."
			: "Your personal bots can run commands and read and write files in these folders.";
	const error = paragraph("", "error");
	error.setAttribute("role", "alert");
	const add = button("Trust a folder…", async () => {
		add.disabled = true;
		const result = await window.thisComputer.addTrustedFolder(account.memberKey);
		add.disabled = false;
		error.textContent = result.ok ? "" : result.message;
	});
	add.classList.add("secondary");
	const confinement = paragraph(commands.text, commands.warning ? "error" : "detail");
	part.append(
		heading("Trusted folders", "h3"),
		paragraph(intro, "detail"),
		folders,
		add,
		error,
		confinement,
	);
	return part;
}

function mcpServerItem(memberKey: string, server: LocalMcpServerSummary): HTMLLIElement {
	const item = document.createElement("li");
	const about = document.createElement("div");
	about.append(paragraph(server.handle, "name"), paragraph(server.url, "detail"));
	const error = paragraph("", "error");
	const actions = document.createElement("div");
	actions.className = "row";
	if (server.status === "needsSignIn") {
		const signIn = button("Sign in", async () => {
			signIn.disabled = true;
			signIn.textContent = "Finish in your browser…";
			const result = await window.thisComputer.signInToMcpServer(memberKey, server.handle);
			signIn.disabled = false;
			signIn.textContent = "Sign in";
			error.textContent = result.ok ? "" : result.message;
		});
		actions.append(signIn);
	}
	const remove = button("Remove", () => {
		remove.disabled = true;
		void window.thisComputer.removeMcpServer(memberKey, server.handle);
	});
	remove.classList.add("secondary");
	actions.append(remove);
	item.append(about, paragraph(mcpServerStatus(server), "detail"), actions, error);
	return item;
}

function mcpServerStatus(server: LocalMcpServerSummary): string {
	switch (server.status) {
		case "checking":
			return "Checking…";
		case "needsSignIn":
			return "Needs sign-in";
		case "unreachable":
			return "Can't be reached";
		case "ready": {
			const tools = server.toolCount === 1 ? "1 tool" : `${server.toolCount} tools`;
			return server.signedIn ? `Signed in · ${tools}` : tools;
		}
	}
}

function addForm(memberKey: string): HTMLFormElement {
	const existing = addForms.get(memberKey);
	if (existing) return existing;
	const form = document.createElement("form");
	const address = document.createElement("input");
	address.type = "text";
	address.inputMode = "url";
	address.spellcheck = false;
	address.placeholder = "http://localhost:3773/mcp";
	address.setAttribute("aria-label", "MCP server address");
	const add = document.createElement("button");
	add.type = "submit";
	add.textContent = "Add MCP server";
	const error = paragraph("", "error");
	error.setAttribute("role", "alert");
	form.append(address, error, add);
	form.addEventListener("submit", async (event) => {
		event.preventDefault();
		add.disabled = true;
		const result = await window.thisComputer.addMcpServer(memberKey, address.value);
		add.disabled = false;
		error.textContent = result.ok ? "" : result.message;
		if (result.ok) address.value = "";
	});
	addForms.set(memberKey, form);
	return form;
}

function heading(text: string, level: "h2" | "h3" = "h2"): HTMLHeadingElement {
	const created = document.createElement(level);
	created.textContent = text;
	return created;
}

function paragraph(text: string, className: string): HTMLParagraphElement {
	const created = document.createElement("p");
	created.className = className;
	created.textContent = text;
	return created;
}

function button(text: string, click: () => void): HTMLButtonElement {
	const created = document.createElement("button");
	created.type = "button";
	created.textContent = text;
	created.addEventListener("click", click);
	return created;
}

window.thisComputer.onChange(() => void render());
void render();
