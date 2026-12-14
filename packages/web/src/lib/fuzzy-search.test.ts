import { describe, expect, it } from "vitest";
import { fuzzySearch } from "./fuzzy-search.ts";

const bots = [
	{ name: "Quill", description: "Writes research briefs" },
	{ name: "Research Desk", description: "Answers questions" },
	{ name: "東京", description: null },
	{ name: "Робот", description: null },
];
const byNameThenDescription = [
	(bot: (typeof bots)[number]) => bot.name,
	(bot: (typeof bots)[number]) => bot.description,
];

describe("fuzzySearch", () => {
	it("lists matches on the first field before matches only on the second", () => {
		expect(fuzzySearch(bots, byNameThenDescription, "research").map((bot) => bot.name)).toEqual([
			"Research Desk",
			"Quill",
		]);
	});

	it("finds names written in any script", () => {
		expect(fuzzySearch(bots, byNameThenDescription, "東京").map((bot) => bot.name)).toEqual([
			"東京",
		]);
		expect(fuzzySearch(bots, byNameThenDescription, "Робот").map((bot) => bot.name)).toEqual([
			"Робот",
		]);
	});

	it("matches a search of only symbols as typed", () => {
		expect(fuzzySearch(["@night", "day"], [(text) => text], "@")).toEqual(["@night"]);
	});

	it("forgives a typo", () => {
		expect(fuzzySearch(bots, byNameThenDescription, "reserch desk").map((bot) => bot.name)).toEqual(
			["Research Desk"],
		);
	});
});
