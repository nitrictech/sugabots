import type {
	ListedFile,
	ListedUpload,
	ListedWrittenFile,
	WrittenFileKind,
} from "@sugabots/contracts";

const HOUR_MS = 60 * 60 * 1000;
/** How many of {@link busyProjectFiles} changed today. */
export const BUSY_TODAY_COUNT = 12;
/** How many of {@link busyProjectFiles} changed yesterday. */
export const BUSY_YESTERDAY_COUNT = 15;
/** How many of {@link busyProjectFiles} changed before yesterday, back into last year. */
export const BUSY_EARLIER_COUNT = 273;

/**
 * A busy project's clock: mid-afternoon on 1 October 2026 in whatever time zone
 * the stories run in, so its files fall on the same days and times everywhere.
 */
export const busyNow = new Date(2026, 9, 1, 15, 30);

const WRITTEN_KINDS = ["markdown", "slides", "html"] as const satisfies readonly WrittenFileKind[];
const TOPICS = [
	"Q4 outreach",
	"Pricing",
	"Renewals",
	"Pipeline",
	"Hiring",
	"Churn",
	"Onboarding",
	"Partner program",
	"Support",
	"Roadmap",
	"Board",
	"Competitor",
] as const;
const DOCUMENTS = [
	"plan",
	"review",
	"brief",
	"notes",
	"summary",
	"update",
	"checklist",
	"analysis",
] as const;
const SENT_TYPES = [
	{ extension: "pdf", contentType: "application/pdf" },
	{ extension: "csv", contentType: "text/csv" },
	{ extension: "png", contentType: "image/png" },
] as const;

/** The item at `index`, starting over from the first after the last. */
function cycle<Items extends readonly [unknown, ...unknown[]]>(
	items: Items,
	index: number,
): Items[number] {
	return items[index % items.length] ?? items[0];
}

/**
 * When the `index`th newest of a busy project's files changed: spread over
 * today and yesterday by {@link busyNow}, then one every 31 hours.
 */
function busyChangedAt(index: number): string {
	const midnight = new Date(busyNow.getFullYear(), busyNow.getMonth(), busyNow.getDate()).getTime();
	if (index < BUSY_TODAY_COUNT) {
		const sinceMidnight = busyNow.getTime() - midnight;
		return new Date(
			busyNow.getTime() - (sinceMidnight * (index + 1)) / (BUSY_TODAY_COUNT + 1),
		).toISOString();
	}
	if (index < BUSY_TODAY_COUNT + BUSY_YESTERDAY_COUNT) {
		return new Date(midnight - (index - BUSY_TODAY_COUNT + 1) * 1.5 * HOUR_MS).toISOString();
	}
	const earlier = index - BUSY_TODAY_COUNT - BUSY_YESTERDAY_COUNT + 1;
	return new Date(midnight - (24 + earlier * 31) * HOUR_MS).toISOString();
}

/**
 * A busy project's files, newest first, back into last year. Every fourth was
 * sent in a chat. Each copies `written` or `sent` for the fields it doesn't set.
 */
export function busyProjectFiles({
	written,
	sent,
}: {
	written: ListedWrittenFile;
	sent: ListedUpload;
}): ListedFile[] {
	return Array.from(
		{ length: BUSY_TODAY_COUNT + BUSY_YESTERDAY_COUNT + BUSY_EARLIER_COUNT },
		(_, index) => {
			const name = `${cycle(TOPICS, index)} ${cycle(DOCUMENTS, Math.floor(index / TOPICS.length))}`;
			const updatedAt = busyChangedAt(index);
			const serial = index.toString(16).padStart(12, "0");
			if (index % 4 === 3) {
				const type = cycle(SENT_TYPES, index);
				const title = `${name.toLowerCase().replaceAll(" ", "-")}.${type.extension}`;
				return {
					...sent,
					id: `0199a3a1-0000-7000-8000-${serial}`,
					title,
					original: {
						name: title,
						contentType: type.contentType,
						size: 18_000 + index * 4_093,
					},
					createdAt: updatedAt,
					updatedAt,
				};
			}
			return {
				...written,
				id: `0199a3a1-0000-7000-8000-${serial}`,
				kind: cycle(WRITTEN_KINDS, index),
				title: name,
				version: (index % 5) + 1,
				createdAt: updatedAt,
				updatedAt,
			};
		},
	);
}
