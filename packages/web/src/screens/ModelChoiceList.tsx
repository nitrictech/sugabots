import type { WorkspaceModelsResponse } from "@sugabots/contracts";
import { Check } from "lucide-react";
import { modelName } from "@/lib/model-providers.ts";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";

type ModelChoice = Pick<
	WorkspaceModelsResponse["models"][number],
	"modelId" | "displayName" | "providerId" | "providerName"
>;

/**
 * Models to choose one of, grouped by provider, with the chosen one checked.
 * Without `onChoose` the list only shows which one is chosen.
 */
export function ModelChoiceList({
	headingLevel,
	models,
	chosen,
	onChoose,
	empty,
}: {
	headingLevel?: 2 | 3;
	models: readonly ModelChoice[];
	chosen: string | null | undefined;
	onChoose?: (modelId: string) => void;
	/** Said when there are no models; nothing is shown without it, as while they load. */
	empty?: string;
}) {
	const providerIds = [...new Set(models.map((model) => model.providerId))];
	if (models.length === 0) {
		return (
			empty && (
				<SettingsGroup>
					<SettingsRow label={empty} />
				</SettingsGroup>
			)
		);
	}
	return providerIds.map((providerId) => {
		const inGroup = models.filter((model) => model.providerId === providerId);
		return (
			// Headed by its provider only among others, where it tells them apart.
			<SettingsGroup
				headingLevel={headingLevel}
				key={providerId}
				label={providerIds.length > 1 ? inGroup[0]?.providerName : undefined}
			>
				{inGroup.map((model) => (
					<ModelChoiceRow
						key={model.modelId}
						label={modelName(model)}
						chosen={model.modelId === chosen}
						onChoose={onChoose && (() => onChoose(model.modelId))}
					/>
				))}
			</SettingsGroup>
		);
	});
}

/** One model in a {@link ModelChoiceList}, pressed while it is the one chosen. */
function ModelChoiceRow({
	label,
	chosen,
	onChoose,
}: {
	label: string;
	chosen: boolean;
	onChoose?: () => void;
}) {
	return (
		<SettingsRow
			label={label}
			aria-pressed={onChoose ? chosen : undefined}
			trailing={
				chosen && (
					<Check aria-hidden size={16} strokeWidth={2.6} className="shrink-0 text-primary" />
				)
			}
			onClick={chosen ? undefined : onChoose}
		/>
	);
}
