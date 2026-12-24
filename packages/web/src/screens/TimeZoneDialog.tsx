import { Check } from "@nitric/suga-icons";
import type { TimeZone } from "@sugabots/contracts";
import { useMemo, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import {
	type TimeZoneChoice,
	type TimeZoneRegion,
	timeZoneChoices,
	timeZoneRegions,
	unlistedTimeZone,
} from "@/lib/time-zones.ts";
import { browserTimeZone, useChangeWorkspaceTimeZone } from "@/lib/workspace.ts";
import {
	DialogFormBody,
	DialogFormFooter,
	DialogFormFrame,
	DialogFormHeader,
	DialogFormStep,
} from "@/ui/patterns/dialog-form.tsx";
import { FilterField } from "@/ui/patterns/filter-field.tsx";
import { SettingsGroup, SettingsRow } from "@/ui/patterns/settings-page.tsx";
import { Alert } from "@/ui/primitives/alert.tsx";
import { Dialog } from "@/ui/primitives/dialog.tsx";
import { RowValue } from "@/ui/primitives/list-row.tsx";

/** Change the workspace time zone. */
export function TimeZoneDialog({
	workspaceId,
	current,
	open,
	onOpenChange,
}: {
	workspaceId: string;
	current: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const change = useChangeWorkspaceTimeZone(workspaceId);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogFormFrame>
				{open && (
					<TimeZoneStep
						current={current}
						onChoose={(zone) => change.mutate(zone, { onSuccess: () => onOpenChange(false) })}
						pending={change.isPending}
						error={change.error}
					/>
				)}
			</DialogFormFrame>
		</Dialog>
	);
}

/** Pick the device's time zone or find a zone by place, region or UTC offset. */
export function TimeZoneStep({
	current,
	onChoose,
	onBack,
	pending = false,
	error,
}: {
	current: TimeZone;
	onChoose: (zone: TimeZone) => void;
	onBack?: () => void;
	pending?: boolean;
	error?: unknown;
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
	const alias = search.matches.length === 0 ? unlistedTimeZone(search.query, region) : undefined;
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
				if (moving && !pending) onChoose(chosen);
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
							{search.matches.map(zoneRow)}
							{alias && zoneRow(alias)}
							{!alias && search.matches.length === 0 && (
								<SettingsRow label={noMatchesLabel("time zones", search.query)} />
							)}
						</SettingsGroup>
					)}
				</div>
				{error != null && <Alert variant="destructive">{failureMessage(error)}</Alert>}
			</DialogFormBody>
			<DialogFormFooter
				onCancel={onBack}
				action={pending ? "Saving…" : onBack ? "Choose" : "Save"}
				actionDisabled={!moving || pending}
				cancelDisabled={pending}
			/>
		</DialogFormStep>
	);
}
