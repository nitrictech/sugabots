import type { SearchProvider } from "@sugabots/contracts";
import { BadRequest } from "@sugabots/contracts/http";
import { userText } from "@sugabots/errors";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiAnswers, linear, mount } from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

const route = client.api.searchProviders;

const brave: SearchProvider = {
	id: "0199a3a0-0000-7000-8000-0000000000e1",
	workspaceId: linear.workspaceId,
	builtIn: "brave",
	name: "Brave Search",
	baseUrl: "https://api.search.brave.com/res/v1",
	enabled: false,
	status: "missing_key",
	hasApiKey: false,
	lastTestError: null,
	createdAt: "2026-09-14T00:00:00.000Z",
};
const keyed: SearchProvider = {
	...brave,
	status: "untested",
	hasApiKey: true,
};
const exa: SearchProvider = {
	...brave,
	builtIn: "exa",
	name: "Exa",
	baseUrl: "https://api.exa.ai",
	status: "untested",
	enabled: true,
};

const searchSwitch = () => screen.findByRole("switch", { name: "Bots can use the web" });

function openAdvanced() {
	fireEvent.click(screen.getByRole("button", { name: "Show advanced" }));
	return screen.getByRole("group", { name: "Provider" });
}

beforeEach(() => {
	apiAnswers();
});

afterEach(cleanup);

describe("the Web search settings", () => {
	it("switches on with Exa, and keeps the provider list under Advanced", async () => {
		route.get.mockReturnValue(Effect.succeed({ provider: null }));
		route.replace.mockImplementation(() => {
			route.get.mockReturnValue(Effect.succeed({ provider: exa }));
			return Effect.succeed(exa);
		});
		mount("/suga/settings/search");

		const power = await searchSwitch();
		expect(power.getAttribute("aria-checked")).toBe("false");
		expect(screen.queryByRole("group", { name: "Provider" })).toBeNull();
		fireEvent.click(power);

		await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
		expect(route.replace.mock.calls[0]?.[0]).toMatchObject({
			payload: { builtIn: "exa", enabled: true },
		});
		await waitFor(async () =>
			expect((await searchSwitch()).getAttribute("aria-checked")).toBe("true"),
		);

		const providers = openAdvanced();
		expect(within(providers).getByRole("radio", { name: /Exa/ }).getAttribute("aria-checked")).toBe(
			"true",
		);
		screen.getByText(/Without one, searches use Exa's free tier/);
	});

	it("changes provider from the list, keeping the switch as it was", async () => {
		const searxng = { ...exa, builtIn: "searxng" as const, name: "SearXNG" };
		route.get.mockReturnValue(Effect.succeed({ provider: exa }));
		route.replace.mockImplementation(() => {
			route.get.mockReturnValue(Effect.succeed({ provider: searxng }));
			return Effect.succeed(searxng);
		});
		mount("/suga/settings/search");
		await searchSwitch();

		fireEvent.click(within(openAdvanced()).getByRole("radio", { name: /SearXNG/ }));

		await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
		expect(route.replace.mock.calls[0]?.[0]).toMatchObject({
			payload: { builtIn: "searxng", enabled: true },
		});
		await screen.findByRole("heading", { name: "SearXNG" });
	});

	it("switches the web off on a swap to a provider that needs a key, until it has one", async () => {
		route.get.mockReturnValue(Effect.succeed({ provider: exa }));
		route.replace.mockImplementation(() => {
			route.get.mockReturnValue(Effect.succeed({ provider: brave }));
			return Effect.succeed(brave);
		});
		mount("/suga/settings/search");
		await searchSwitch();

		fireEvent.click(within(openAdvanced()).getByRole("radio", { name: /Brave Search/ }));

		// The API refuses a provider that is on without a key, so the swap turns the web off.
		await waitFor(() => expect(route.replace).toHaveBeenCalledOnce());
		expect(route.replace.mock.calls[0]?.[0]).toMatchObject({
			payload: { builtIn: "brave", enabled: false },
		});
		await screen.findByRole("heading", { name: "Brave Search" });
		const power = await searchSwitch();
		await waitFor(() => expect(power.getAttribute("aria-checked")).toBe("false"));
		expect(power.hasAttribute("data-disabled")).toBe(true);
	});

	it("holds the switch off until a provider that needs a key has one", async () => {
		route.get.mockReturnValue(Effect.succeed({ provider: brave }));
		route.update.mockImplementation(
			(request: { payload: { changes: Record<string, unknown> } }) => {
				const next = { ...keyed, enabled: request.payload.changes.enabled === true };
				route.get.mockReturnValue(Effect.succeed({ provider: next }));
				return Effect.succeed(next);
			},
		);
		mount("/suga/settings/search");

		expect((await searchSwitch()).hasAttribute("data-disabled")).toBe(true);
		screen.getByText("Brave Search needs an API key first. Add it below.");
		const key = screen.getByLabelText("API key");
		key.focus();
		fireEvent.change(key, { target: { value: "brave-key" } });
		fireEvent.keyDown(key, { key: "Enter" });

		await waitFor(() => expect(route.update).toHaveBeenCalledOnce());
		expect(route.update.mock.calls[0]?.[0]).toMatchObject({
			payload: { changes: { apiKey: "brave-key" } },
		});
		await screen.findByText("••••••••");

		const power = await searchSwitch();
		await waitFor(() => expect(power.hasAttribute("data-disabled")).toBe(false));
		fireEvent.click(power);

		await waitFor(() => expect(route.update).toHaveBeenCalledTimes(2));
		expect(route.update.mock.calls[1]?.[0]).toMatchObject({
			payload: { changes: { enabled: true } },
		});
	});

	it("keeps a rejected replacement key editable until the member cancels", async () => {
		route.get.mockReturnValue(Effect.succeed({ provider: keyed }));
		route.update.mockReturnValue(
			Effect.fail(new BadRequest({ message: userText`Check the key.` })),
		);
		mount("/suga/settings/search");
		await searchSwitch();
		openAdvanced();

		fireEvent.click(screen.getByRole("button", { name: "Replace" }));
		const key = screen.getByLabelText("API key");
		expect(document.activeElement).toBe(key);
		fireEvent.change(key, { target: { value: "replacement" } });
		fireEvent.keyDown(key, { key: "Enter" });
		await screen.findByText("Check the key.");
		expect(screen.getByLabelText("API key")).toHaveProperty("value", "replacement");

		fireEvent.keyDown(key, { key: "Escape" });
		await screen.findByRole("button", { name: "Replace" });
		expect(route.update).toHaveBeenCalledOnce();
	});

	it("removes a saved key after asking", async () => {
		route.get.mockReturnValue(Effect.succeed({ provider: keyed }));
		route.update.mockImplementation(() => {
			route.get.mockReturnValue(Effect.succeed({ provider: brave }));
			return Effect.succeed(brave);
		});
		mount("/suga/settings/search");
		await searchSwitch();
		openAdvanced();

		fireEvent.click(screen.getByRole("button", { name: "Remove" }));
		const dialog = await screen.findByRole("dialog", { name: "Remove the Brave Search key?" });
		expect(route.update).not.toHaveBeenCalled();
		fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

		await waitFor(() =>
			expect(route.update.mock.calls[0]?.[0]).toMatchObject({
				payload: { changes: { apiKey: null } },
			}),
		);
		await screen.findByPlaceholderText("Paste your key");
	});

	it("runs a test search and says how it went", async () => {
		route.get.mockReturnValue(Effect.succeed({ provider: keyed }));
		route.test.mockReturnValue(Effect.succeed({ reachable: true, latencyMs: 212, results: 8 }));
		mount("/suga/settings/search");
		await searchSwitch();
		openAdvanced();

		fireEvent.click(screen.getByRole("button", { name: /Test search/ }));

		await screen.findByText("Search works");
	});

	it("tells an editor the pane is for administrators", async () => {
		apiAnswers({ role: "editor" });
		mount("/suga/settings/search");

		await screen.findByText("Only workspace administrators can manage web search.");
		expect(route.get).not.toHaveBeenCalled();
	});
});
