import {
	type ComputerDisk,
	computerDiskLevel,
	computerDiskPercent,
	formatDiskSize,
} from "@sugabots/contracts";
import { RowValue } from "@/ui/primitives/list-row.tsx";

import { Meter } from "@/ui/primitives/meter.tsx";
import { Text } from "@/ui/primitives/typography.tsx";

/** Each level's tone, red only once commands are about to fail; normal keeps the default colors. */
const LEVEL_TONES = {
	normal: undefined,
	warning: "warning",
	critical: "destructive",
} as const;

/** How full a computer's disk is, as a thin bar that turns amber, then red, as it fills. */
export function DiskMeter({ disk, label }: { disk: ComputerDisk; label: string }) {
	const percent = computerDiskPercent(disk);
	return (
		<Meter
			aria-label={label}
			value={percent}
			className="my-1.5"
			tone={LEVEL_TONES[computerDiskLevel(disk)]}
		/>
	);
}

/** The share of the disk in use, coloured as {@link DiskMeter} is once it nears full. */
export function DiskPercent({ disk }: { disk: ComputerDisk }) {
	return (
		<RowValue>
			<Text as="span" tone={LEVEL_TONES[computerDiskLevel(disk)]}>
				{computerDiskPercent(disk)}%
			</Text>
		</RowValue>
	);
}

/** Such as "18.4 GB of 20 GB". */
export function diskSummary(disk: ComputerDisk) {
	return `${formatDiskSize(disk.usedBytes)} of ${formatDiskSize(disk.totalBytes)}`;
}
