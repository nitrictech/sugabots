import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	apiAnswers,
	bots,
	linear,
	MODELS,
	modelProviders,
	mount,
	systemBots,
	writeDraft,
} from "@/api.test-support.tsx";
import { client } from "@/client.test-support.ts";

vi.mock("@/api.ts", () => import("@/client.test-support.ts"));

beforeEach(() => {
	apiAnswers();
});

afterEach(cleanup);

const [openai] = modelProviders;
if (!openai) throw new Error("fixture");

describe("a provider's API key", () => {
	it("is masked, and replaced without being shown", async () => {
		mount(`/suga/settings/providers/${openai.id}`);

		await screen.findByText("••••••••");
		fireEvent.click(screen.getByRole("button", { name: "Replace" }));
		const field = screen.getByLabelText("OpenAI API key") as HTMLInputElement;
		expect(field.type).toBe("password");
		expect(field.value).toBe("");

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		screen.getByText("••••••••");
	});
});

describe("when a provider was added", () => {
	it("is said beside who connected it", async () => {
		const gateway = {
			...openai,
			id: "0199a3a0-0000-7000-8000-0000000000cf",
			builtIn: null,
			name: "Company gateway",
			connectedBy: {
				id: "0199a3a0-0000-7000-8000-0000000000c1",
				name: "Sam",
				email: "sam@example.com",
				image: null,
			},
		};
		client.api.modelProviders.list.mockReturnValue(Effect.succeed([gateway]));
		mount(`/suga/settings/providers/${gateway.id}`);

		await screen.findByText("Connected by Sam");
	});

	it("is not said for a built-in provider every workspace starts with, which nobody added", async () => {
		client.api.modelProviders.list.mockReturnValue(
			Effect.succeed([
				{
					...openai,
					connectedBy: {
						id: "0199a3a0-0000-7000-8000-0000000000c1",
						name: "Sam",
						email: "sam@example.com",
						image: null,
					},
				},
			]),
		);
		mount(`/suga/settings/providers/${openai.id}`);

		await screen.findByText("Connected by Sam");
		expect(screen.queryByText(/^Added /)).toBeNull();
	});
});

describe("switching a provider on", () => {
	it("switches it on and nothing else", async () => {
		const off = { ...openai, active: false };
		const providers = client.api.modelProviders;
		providers.list.mockReturnValue(Effect.succeed([off]));
		providers.update.mockReturnValue(Effect.succeed({ ...off, active: true }));
		mount(`/suga/settings/providers/${openai.id}`);

		fireEvent.click(await screen.findByRole("switch", { name: `Use ${openai.name}` }));

		await waitFor(() =>
			expect(providers.update.mock.calls[0]?.[0]).toMatchObject({
				payload: { changes: { active: true } },
			}),
		);
		expect(providers.test).not.toHaveBeenCalled();
	});
});

describe("a model's capabilities", () => {
	/** A server the workspace added itself, whose models' capabilities are set here. */
	const gateway = {
		...openai,
		id: "0199a3a0-0000-7000-8000-0000000000cf",
		builtIn: null,
		name: "Company gateway",
	};

	it("can be switched off within what the server reports, and not on beyond it", async () => {
		const providers = client.api.modelProviders;
		const [gpt] = gateway.models;
		if (!gpt) throw new Error("fixture");
		providers.list.mockReturnValue(Effect.succeed([gateway]));
		providers.updateModel.mockImplementation(() => {
			providers.list.mockReturnValue(
				Effect.succeed([{ ...gateway, models: [{ ...gpt, disabledCapabilities: ["vision"] }] }]),
			);
			return Effect.succeed({ updated: 1 });
		});
		mount(`/suga/settings/providers/${gateway.id}`);

		await screen.findByRole("img", { name: "Vision" });
		fireEvent.click(await screen.findByRole("button", { name: "What gpt-5 can do" }));
		const dialog = await screen.findByRole("dialog", { name: "What it can do" });
		// gpt-5 reports tools, vision and images: those can go off, the rest are not offered.
		expect(within(dialog).queryByRole("switch", { name: "Thinking" })).toBeNull();
		fireEvent.click(within(dialog).getByRole("switch", { name: "Vision" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));

		await waitFor(() =>
			expect(providers.updateModel).toHaveBeenCalledWith({
				params: { workspace: expect.any(String), providerId: gateway.id, modelId: gpt.id },
				payload: { changes: { disabledCapabilities: ["vision"] } },
			}),
		);
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "What it can do" })).toBeNull(),
		);
		await waitFor(() => expect(screen.queryByRole("img", { name: "Vision" })).toBeNull());
	});
});

/** Puts the system bots, such as Compaction, on `model`. */
function systemBotsOn(model: string) {
	client.api.systemBots.list.mockReturnValue(
		Effect.succeed(systemBots.map((bot) => ({ ...bot, model }))),
	);
}

describe("switching off a model bots run on", () => {
	const [, anthropic] = modelProviders;
	const [opus, sonnet] = MODELS;
	if (!anthropic || !opus || !sonnet) throw new Error("fixture");

	it("moves the bots to the chosen model and keeps the open project draft sendable", async () => {
		const providers = client.api.modelProviders;
		const offered = (modelId: string) => ({
			providerId: anthropic.id,
			providerName: anthropic.name,
			providerBuiltIn: "anthropic" as const,
			modelId,
			displayName: null,
			capabilities: ["tools" as const],
		});
		providers.listEnabledModels.mockReturnValue(
			Effect.succeed({ models: [offered(opus), offered(sonnet)], defaultModel: sonnet }),
		);
		providers.switchOffModel.mockImplementation(() => {
			const moved = Effect.succeed(bots.map((bot) => ({ ...bot, model: sonnet })));
			client.api.bots.list.mockReturnValue(moved);
			client.api.projects.listBots.mockReturnValue(moved);
			providers.listEnabledModels.mockReturnValue(
				Effect.succeed({ models: [offered(sonnet)], defaultModel: sonnet }),
			);
			return Effect.succeed({ moved: 2 });
		});
		systemBotsOn(sonnet);
		const { router } = mount("/suga/projects/sales/new");
		writeDraft(await screen.findByLabelText("Message Sales"), `@${linear.handle} check the prices`);
		await screen.findByText(opus);
		await router.navigate({ to: ".", search: { settings: `providers/${anthropic.id}` } });

		fireEvent.click(await screen.findByRole("switch", { name: `Bots can use ${opus}` }));
		const dialog = await screen.findByRole("dialog", { name: `Turn off ${opus}` });
		const moving = within(dialog).getByRole("list", { name: `Bots on ${opus}` });
		expect(
			within(moving)
				.getAllByRole("img")
				.map((face) => face.getAttribute("aria-label")),
		).toEqual(["Issue Triager", "Linear Handler"]);
		within(dialog).getByRole("button", { name: sonnet, pressed: true });
		fireEvent.click(within(dialog).getByRole("button", { name: "Move bots and turn off" }));

		await waitFor(() =>
			expect(providers.switchOffModel).toHaveBeenCalledWith({
				params: {
					workspace: expect.any(String),
					providerId: anthropic.id,
					modelId: anthropic.models[0]?.id,
				},
				payload: { moveBotsTo: sonnet },
			}),
		);
		expect(providers.updateModel).not.toHaveBeenCalled();
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: `Turn off ${opus}` })).toBeNull(),
		);
		await router.navigate({ to: ".", search: {} });
		await screen.findByText(sonnet);
		expect(screen.getByRole("button", { name: "Start chat" })).toHaveProperty("disabled", false);
	});
});

describe("switching off a provider whose models bots run on", () => {
	const [openai, anthropic] = modelProviders;
	const [opus, sonnet] = MODELS;
	if (!openai || !anthropic || !opus || !sonnet) throw new Error("fixture");

	it("moves the bots to another provider's model as it switches the provider off", async () => {
		const providers = client.api.modelProviders;
		const offered = (providerId: string, modelId: string) => ({
			providerId,
			providerName: providerId === anthropic.id ? anthropic.name : openai.name,
			providerBuiltIn: null,
			modelId,
			displayName: null,
			capabilities: ["tools" as const],
		});
		providers.listEnabledModels.mockReturnValue(
			Effect.succeed({
				models: [offered(anthropic.id, opus), offered(openai.id, sonnet)],
				defaultModel: sonnet,
			}),
		);
		providers.switchOff.mockReturnValue(Effect.succeed({ moved: 2 }));
		systemBotsOn(sonnet);
		mount(`/suga/settings/providers/${anthropic.id}`);

		fireEvent.click(await screen.findByRole("switch", { name: `Use ${anthropic.name}` }));
		const dialog = await screen.findByRole("dialog", { name: `Turn off ${anthropic.name}` });
		const faces = within(dialog).getByRole("list", { name: `Bots on ${opus}` });
		within(faces).getByRole("img", { name: "Issue Triager" });
		within(faces).getByRole("img", { name: "Linear Handler" });
		within(dialog).getByRole("button", { name: `Move ${opus} bots to: ${sonnet}` });
		fireEvent.click(within(dialog).getByRole("button", { name: "Move bots and turn off" }));

		await waitFor(() =>
			expect(providers.switchOff).toHaveBeenCalledWith({
				params: { workspace: expect.any(String), providerId: anthropic.id },
				payload: { moveBots: [{ from: opus, to: sonnet }] },
			}),
		);
		expect(providers.update).not.toHaveBeenCalled();
	});
});

describe("switching off the model system bots run on", () => {
	const [, anthropic] = modelProviders;
	const [opus, sonnet] = MODELS;
	if (!anthropic || !opus || !sonnet) throw new Error("fixture");

	it("moves the system bots with the bots as it switches the model off", async () => {
		const providers = client.api.modelProviders;
		providers.listEnabledModels.mockReturnValue(
			Effect.succeed({
				models: [opus, sonnet].map((modelId) => ({
					providerId: anthropic.id,
					providerName: anthropic.name,
					providerBuiltIn: "anthropic" as const,
					modelId,
					displayName: null,
					capabilities: ["tools" as const],
				})),
				defaultModel: sonnet,
			}),
		);
		providers.switchOffModel.mockReturnValue(Effect.succeed({ moved: 2 }));
		systemBotsOn(opus);
		mount(`/suga/settings/providers/${anthropic.id}`);

		fireEvent.click(await screen.findByRole("switch", { name: `Bots can use ${opus}` }));
		const dialog = await screen.findByRole("dialog", { name: `Turn off ${opus}` });
		within(dialog).getByRole("button", { name: `Move system bots to: ${sonnet}` });
		fireEvent.click(within(dialog).getByRole("button", { name: "Move and turn off" }));

		await waitFor(() =>
			expect(providers.switchOffModel).toHaveBeenCalledWith({
				params: {
					workspace: expect.any(String),
					providerId: anthropic.id,
					modelId: anthropic.models[0]?.id,
				},
				payload: { moveBotsTo: sonnet, newBotsTo: undefined, systemBotsTo: sonnet },
			}),
		);
	});
});
