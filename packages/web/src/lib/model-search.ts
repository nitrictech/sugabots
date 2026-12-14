import type { ProviderModel } from "@sugabots/contracts";
import { fuzzySearch } from "@/lib/fuzzy-search.ts";

/** The models whose id or display name match `query`'s words in any order, best match first; all of them for an empty query. */
export function searchModels<Model extends Pick<ProviderModel, "modelId" | "displayName">>(
	models: readonly Model[],
	query: string,
): Model[] {
	return fuzzySearch(
		models,
		[(model) => `${model.modelId} ${model.displayName ?? ""} ${withoutSeparators(model.modelId)}`],
		query,
	);
}

/** A word that runs an id's parts together, like "gpt4o", matches only the id with its `-` and `.` removed. */
function withoutSeparators(modelId: string): string {
	return modelId.replace(/[^a-z\d]+/gi, "");
}
