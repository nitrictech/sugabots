import type { LanguageModelUsage } from "ai";
import { describe, expect, it } from "vitest";
import { modelsDev, type ProviderIdentity } from "../providers/model-providers/dialects/index.ts";
import { requestCost } from "./request-cost.ts";

const usage = (raw?: LanguageModelUsage["raw"]): LanguageModelUsage => ({
	inputTokens: 1_000_000,
	inputTokenDetails: { noCacheTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 },
	outputTokens: 100_000,
	outputTokenDetails: { textTokens: 100_000, reasoningTokens: 0 },
	totalTokens: 1_100_000,
	...(raw ? { raw } : {}),
});

const registry = {
	version: "models.dev@test",
	cost: (model: string) => (model === "priced" ? { input: 3, output: 15 } : undefined),
};

const provider = (
	builtIn: ProviderIdentity["builtIn"],
	signedIn = false,
): ProviderIdentity & { signedIn: boolean } => ({
	builtIn,
	baseUrl: "https://models.example/v1",
	apiFormat: "openai",
	signedIn,
});

describe("requestCost", () => {
	it("prices a request from the registry's published rates", () => {
		const cost = requestCost(provider("anthropic"), "priced", usage(), registry);
		expect(cost?.source).toBe("models.dev@test");
		expect(cost?.usd).toBeCloseTo(3 + 1.5);
	});

	it("leaves the cost unknown for a model with no published price", () => {
		expect(requestCost(provider("anthropic"), "unlisted", usage(), registry)).toBeUndefined();
		expect(requestCost(provider(null), "unlisted", usage(), registry)).toBeUndefined();
	});

	it("charges nothing for a server the workspace runs itself", () => {
		expect(requestCost(provider("ollama"), "priced", usage(), registry)).toEqual({
			usd: 0,
			source: "local",
		});
	});

	it("charges nothing per request for a ChatGPT subscription", () => {
		expect(requestCost(provider("chatgpt", true), "priced", usage(), registry)).toEqual({
			usd: 0,
			source: "subscription",
		});
	});

	it("prices a request a provider that signs in made with a key", () => {
		const cost = requestCost(provider("supergrok"), "priced", usage(), registry);
		expect(cost?.source).toBe("models.dev@test");
		expect(cost?.usd).toBeCloseTo(3 + 1.5);
	});

	it("believes OpenRouter's own figure over the published rates", () => {
		expect(requestCost(provider("openrouter"), "priced", usage({ cost: 0.25 }), registry)).toEqual({
			usd: 0.25,
			source: "provider-reported",
		});
		expect(requestCost(provider("openrouter"), "priced", usage(), registry)?.source).toBe(
			"models.dev@test",
		);
	});

	it("prices a Gemini model by the id it is requested with, not the id Gemini lists", () => {
		const gemini = {
			builtIn: "gemini",
			baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
			apiFormat: "openai",
			signedIn: false,
		} as const;
		const listed = requestCost(gemini, "models/gemini-2.5-flash", usage(), modelsDev);
		expect(listed?.usd).toBeCloseTo(0.3 + 0.25);
		expect(requestCost(gemini, "gemini-2.5-flash", usage(), modelsDev)).toEqual(listed);
	});

	it("prices xAI's reasoning tokens, which it reports outside its completion tokens", () => {
		const xaiUsage = (
			input: number,
			completion: number,
			reasoning: number,
		): LanguageModelUsage => ({
			inputTokens: input,
			inputTokenDetails: { noCacheTokens: input, cacheReadTokens: 0, cacheWriteTokens: 0 },
			outputTokens: completion,
			outputTokenDetails: { textTokens: completion, reasoningTokens: reasoning },
			totalTokens: input + completion + reasoning,
		});
		const reference = requestCost(provider("xai"), "priced", xaiUsage(32, 9, 94), registry);
		expect(reference?.usd).toBeCloseTo((32 * 3 + 103 * 15) / 1_000_000, 9);
		const mostlyText = requestCost(provider("xai"), "priced", xaiUsage(0, 500, 300), registry);
		expect(mostlyText?.usd).toBeCloseTo((800 * 15) / 1_000_000, 9);
	});
});
