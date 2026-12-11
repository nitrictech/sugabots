import { InvalidSkillFolder } from "@sugabots/contracts/errors/skills";
import {
	classifySkillFile,
	MAX_SKILL_BYTES,
	MAX_SKILL_MARKDOWN_CHARACTERS,
	type SkillFolder,
} from "@sugabots/contracts/skills";
import { Effect } from "effect";

export const makeSkillFolder = (
	name: string,
	description: string,
	instructions: string,
	files: SkillFolder["files"],
): Effect.Effect<SkillFolder, InvalidSkillFolder> =>
	Effect.gen(function* () {
		const paths = new Set<string>(["skill.md"]);
		for (const { path, content } of files) {
			const normalized = path.normalize("NFC").toLowerCase();
			if (
				!path.isWellFormed() ||
				// biome-ignore lint/suspicious/noControlCharactersInRegex: Paths reject control characters, including NUL.
				/[\\:\u0000-\u001F\u007F]/u.test(path) ||
				path.split("/").some((part) => !part || part === "." || part === "..") ||
				paths.has(normalized)
			) {
				return yield* new InvalidSkillFolder({ reason: "path" });
			}
			if (classifySkillFile(path, content) === "dropped") {
				return yield* new InvalidSkillFolder({ reason: "text" });
			}
			paths.add(normalized);
		}
		for (const path of paths) {
			const parts = path.split("/");
			if (parts.some((_, index) => index > 0 && paths.has(parts.slice(0, index).join("/")))) {
				return yield* new InvalidSkillFolder({ reason: "path" });
			}
		}
		if (classifySkillFile("SKILL.md", instructions) === "dropped") {
			return yield* new InvalidSkillFolder({ reason: "text" });
		}
		const quotedDescription = JSON.stringify(description).replace(
			/[\u0085\u2028\u2029]/gu,
			(character) => `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`,
		);
		const skillMd = `---\nname: "${name}"\ndescription: ${quotedDescription}\n---\n${instructions}`;
		const bytes = files.reduce(
			(total, { path, content }) => total + Buffer.byteLength(path) + Buffer.byteLength(content),
			Buffer.byteLength("SKILL.md") + Buffer.byteLength(skillMd),
		);
		if (skillMd.length > MAX_SKILL_MARKDOWN_CHARACTERS || bytes > MAX_SKILL_BYTES) {
			return yield* new InvalidSkillFolder({ reason: "size" });
		}
		return { skillMd, files };
	});

export const skillInstructions = (folder: SkillFolder): string =>
	folder.skillMd.slice(folder.skillMd.indexOf("\n---\n") + "\n---\n".length);
