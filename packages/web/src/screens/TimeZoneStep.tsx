import { Check } from "@nitric/suga-icons";
import type { TimeZone } from "@sugabots/contracts";
import { useMemo, useState } from "react";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import {
	browserTimeZone,
	type TimeZoneChoice,
	type TimeZoneRegion,
	timeZoneChoices,
	timeZoneRegions,
	unlistedTimeZone,
} from "@/lib/time-zones.ts";
import {
	DialogFormBody,
	DialogFormFooter,
	DialogFormHeader,
	DialogFormStep,
} from "@/ui/patterns/dialog-form.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";

/** Pick the device's time zone or find a zone by place, region or UTC offset. */
export function TimeZoneStep({
	current,
	onChoose,
	onBack,
}: {
	current: TimeZone;
	onChoose: (zone: TimeZone) => void;
	onBack: () => void;
}) {
	const device = browserTimeZone();
	const choices = useMemo(() => timeZoneChoices(new Date(), current, device), [current, device]);
	const regions = useMemo(() => timeZoneRegions(choices), [choices]);
	const [region, setRegion] = useState<TimeZoneRegion | undefined>();
	const [chosen, setChosen] = useState<TimeZone | undefined>();
	// A zone is found by its name, read with spaces for its underscores, or by its offset.
	const search = useSearchFilter(region?.choices ?? choices, (choice) => [
		choice.zone,
		choice.zone.replaceAll("_", " "),
		choice.offset,
	]);
	const typed = search.searching ? unlistedTimeZone(search.query, region) : undefined;
	// An older alias can already be a fuzzy match for the requested name.
	const alias =
		typed && !search.matches.some(({ zone }) => zone.toLowerCase() === typed.zone.toLowerCase())
			? typed
			: undefined;
	const deviceChoice = choices.find((choice) => choice.zone === device);
	const selected = chosen ?? current;
	const moving = chosen !== undefined && chosen !== current;

	function browse(next: TimeZoneRegion | undefined) {
		setRegion(next);
		search.setQuery("");
	}

	const zoneRow = (choice: TimeZoneChoice) => (
		<SettingsRow
			key={choice.zone}
			label={choice.place}
			sub={choice.zone}
			trailing={
				<>
					<RowValue>{choice.offset}</RowValue>
					<Check
						aria-hidden
						className={choice.zone === selected ? "shrink-0 text-primary" : "invisible shrink-0"}
					/>
					{choice.zone === selected && <span className="sr-only">Chosen</span>}
				</>
			}
			onClick={() => setChosen(choice.zone)}
		/>
	);

	const regionRow = (each: TimeZoneRegion) => {
		const selectedHere = each.choices.find((choice) => choice.zone === selected);
		return (
			<SettingsRow
				key={each.name}
				label={each.name}
				// The chosen zone in place of the count, so every row keeps one height.
				trailing={<RowValue>{selectedHere?.place ?? `${each.choices.length} zones`}</RowValue>}
				chevron
				onClick={() => browse(each)}
			/>
		);
	};

	const filterLabel = region ? `Filter time zones in ${region.name}` : "Filter time zones";

	return (
		<DialogFormStep
			onSubmit={(event) => {
				event.preventDefault();
				if (moving) onChoose(chosen);
			}}
		>
			<DialogFormHeader
				title={region?.name ?? "Time zone"}
				onBack={region ? () => browse(undefined) : onBack}
			/>
			<DialogFormBody>
				<FilterField label={filterLabel} value={search.query} onChange={search.setQuery} />
				{/* One height on every step, so going into a region and back doesn't resize the dialog. */}
				<div className="-mx-1 flex h-time-zones flex-col gap-5 overflow-y-auto px-1">
					{!search.searching && !region ? (
						<>
							{deviceChoice && <SettingsGroup>{zoneRow(deviceChoice)}</SettingsGroup>}
							<SettingsGroup headingLevel={3} label="Regions">
								{regions.map(regionRow)}
							</SettingsGroup>
						</>
					) : (
						<SettingsGroup>
							{alias && zoneRow(alias)}
							{search.matches.map(zoneRow)}
							{!alias && search.matches.length === 0 && (
								<SettingsRow label={noMatchesLabel("time zones", search.query)} />
							)}
						</SettingsGroup>
					)}
				</div>
			</DialogFormBody>
			<DialogFormFooter onCancel={onBack} action="Choose" actionDisabled={!moving} />
		</DialogFormStep>
	);
}
