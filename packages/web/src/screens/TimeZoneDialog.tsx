import type { TimeZone } from "@sugabots/contracts";
import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { failureMessage } from "@/lib/failure.ts";
import { noMatchesLabel, useSearchFilter } from "@/lib/search-filter.ts";
import {
	type TimeZoneChoice,
	type TimeZoneRegion,
	timeZoneChoices,
	timeZonePlace,
	timeZoneRegions,
} from "@/lib/time-zones.ts";
import {
	browserTimeZone,
	useChangeWorkspaceTimeZone,
	useWorkspaceTimeZone,
} from "@/lib/workspace.ts";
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
import { Note } from "@/ui/primitives/note.tsx";

/**
 * Choosing the workspace's time zone: this device's, or one from a region,
 * or any found by typing part of its name. When routines run on its time, it
 * says from the start that they move with it, so choosing a zone doesn't
 * resize it.
 */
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
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogFormFrame>
				{open && (
					<TimeZoneStep
						workspaceId={workspaceId}
						current={current}
						done={() => onOpenChange(false)}
					/>
				)}
			</DialogFormFrame>
		</Dialog>
	);
}

function TimeZoneStep({
	workspaceId,
	current,
	done,
}: {
	workspaceId: string;
	current: string;
	done: () => void;
}) {
	const withRoutines = useWorkspaceTimeZone(workspaceId, true).data?.automationsWithRoutines ?? 0;
	const change = useChangeWorkspaceTimeZone(workspaceId);
	const choices = useMemo(() => timeZoneChoices(new Date()), []);
	const regions = useMemo(() => timeZoneRegions(choices), [choices]);
	const [region, setRegion] = useState<TimeZoneRegion | undefined>();
	const [chosen, setChosen] = useState<TimeZone | undefined>();
	// A zone is found by its name, read with spaces for its underscores, or by its offset.
	const search = useSearchFilter(region?.choices ?? choices, (choice) => [
		choice.zone.replaceAll("_", " "),
		choice.offset,
	]);
	const device = browserTimeZone();
	const deviceChoice = choices.find((choice) => choice.zone === device);
	const selected = chosen ?? current;
	const moving = chosen !== undefined && chosen !== current;

	async function save() {
		if (!moving) return;
		try {
			await change.mutateAsync(chosen);
		} catch {
			return;
		}
		done();
	}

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
						size={16}
						strokeWidth={2.4}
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
				void save();
			}}
		>
			<DialogFormHeader
				title={region?.name ?? "Time zone"}
				onBack={region ? () => browse(undefined) : undefined}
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
							{search.matches.length === 0 && (
								<SettingsRow label={noMatchesLabel("time zones", search.query)} />
							)}
						</SettingsGroup>
					)}
				</div>
				{withRoutines > 0 && (
					<Note>
						All routines on {timeZonePlace(current)} time will now run in whichever zone you pick.
					</Note>
				)}
				{change.error && <Alert variant="destructive">{failureMessage(change.error)}</Alert>}
			</DialogFormBody>
			<DialogFormFooter
				action={change.isPending ? "Saving…" : "Save"}
				actionDisabled={!moving || change.isPending}
				cancelDisabled={change.isPending}
			/>
		</DialogFormStep>
	);
}
