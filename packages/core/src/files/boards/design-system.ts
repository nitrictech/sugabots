import type { Board } from "@sugabots/contracts/boards";
import { readDesignSystem } from "@sugabots/contracts/design-system";
import { and, eq } from "drizzle-orm";
import { Effect } from "effect";
import type { BlobStore } from "../../blob-store/blob-store.ts";
import { query } from "../../database/database.ts";
import { file, fileVersion } from "../../database/schema.ts";
import { versionContent } from "../versions.ts";

// A member reaches every written file in a project they reach. Restrict even
// client-supplied pins to that project, including when redeeming a page address.
export function designSystemStyle(
	blobs: BlobStore.Interface,
	projectId: string,
	pin: Board["designSystem"],
) {
	return Effect.gen(function* () {
		if (!pin) return "";
		const [version] = yield* query((db) =>
			db
				.select({ id: fileVersion.id })
				.from(file)
				.innerJoin(fileVersion, eq(fileVersion.fileId, file.id))
				.where(
					and(
						eq(file.id, pin.fileId),
						eq(file.projectId, projectId),
						eq(file.kind, "design-system"),
						eq(fileVersion.number, pin.version),
					),
				),
		);
		if (!version) return "";
		const { tokens } = yield* readDesignSystem(
			yield* versionContent(blobs, pin.fileId, version.id),
		).pipe(Effect.orDie);
		const prefixes = {
			colors: "color",
			fonts: "font",
			fontSizes: "text-size",
			spacing: "space",
			radii: "radius",
		} as const;
		const declarations = Object.entries(prefixes).flatMap(([group, prefix]) =>
			Object.entries(tokens[group as keyof typeof tokens] ?? {}).map(
				([name, value]) => `--${prefix}-${name}: ${value};`,
			),
		);
		return `<style>:root { ${declarations.join(" ")} }</style>`;
	});
}
