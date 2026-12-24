import { DEFAULT_TIME_ZONE, type TimeZone, timeZoneSchema } from "@sugabots/contracts";
import { Schema } from "effect";

/** A time zone as a list of them shows it. */
export interface TimeZoneChoice {
	readonly zone: TimeZone;
	/** Where it is, as members name it: "Buenos Aires", or "UTC". */
	readonly place: string;
	/** How far it is from UTC now, such as "UTC+11", or "UTC" itself. */
	readonly offset: string;
}

/** The browser's time zone, if the API accepts it. */
export function browserTimeZone(): TimeZone | undefined {
	const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	return Schema.is(timeZoneSchema)(zone) ? zone : undefined;
}

/** `YYYY-MM-DD` for `at` in `timeZone`. */
export function dateIn(at: Date, timeZone: string): string {
	// Canada writes dates the ISO way round.
	return new Intl.DateTimeFormat("en-CA", {
		timeZone,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(at);
}

/** Every time zone this browser lists, by name, with UTC. */
export function timeZoneNames(): TimeZone[] {
	const zones = Intl.supportedValuesOf("timeZone");
	return zones.includes(DEFAULT_TIME_ZONE) ? zones : [DEFAULT_TIME_ZONE, ...zones];
}

/** Include saved and device names even when this browser lists a different alias. */
export function timeZoneChoices(now: Date, ...include: (TimeZone | undefined)[]): TimeZoneChoice[] {
	const zones = new Set(timeZoneNames());
	for (const zone of include) {
		if (Schema.is(timeZoneSchema)(zone)) zones.add(zone);
	}
	return Array.from(zones, (zone) => timeZoneChoice(zone, now));
}

/** A browser can accept a name such as Asia/Kolkata but only list Asia/Calcutta. */
export function unlistedTimeZone(
	query: string,
	region?: TimeZoneRegion,
): TimeZoneChoice | undefined {
	const name = query.trim().replaceAll(" ", "_");
	if (!name) return undefined;
	const candidates = name.includes("/")
		? [name]
		: NAMED_REGIONS.map(([prefix]) => `${prefix}/${name}`);
	for (const zone of candidates) {
		if (!Schema.is(timeZoneSchema)(zone)) continue;
		// Temporal corrects the casing without replacing a current name with an older alias.
		const named =
			typeof Temporal === "undefined"
				? zone.replace(/(?:^|[/_-])[a-z]/g, (initial) => initial.toUpperCase())
				: Temporal.Now.zonedDateTimeISO(zone).timeZoneId;
		const choice = timeZoneChoice(named, new Date());
		if (!region || timeZoneRegions([choice])[0]?.name === region.name) return choice;
	}
	return undefined;
}

function timeZoneChoice(zone: TimeZone, now: Date): TimeZoneChoice {
	return { zone, place: timeZonePlace(zone), offset: utcOffset(zone, now) };
}

/** Zones grouped by where in the world they are, as a list of them is browsed. */
export interface TimeZoneRegion {
	readonly name: string;
	/** Its zones, by place. */
	readonly choices: readonly TimeZoneChoice[];
}

/** The regions a zone's first part names, as members call them, in the order they are listed. */
const NAMED_REGIONS: readonly (readonly [prefix: string, name: string])[] = [
	["Africa", "Africa"],
	["America", "Americas"],
	["Asia", "Asia"],
	["Australia", "Australia"],
	["Europe", "Europe"],
	["Pacific", "Pacific"],
];

/** Where every zone with too few neighbours for a region of its own goes: UTC, the oceans, the poles. */
const OTHER_REGION = "Other";

/** `choices` by region, each region's by place, and the zones of no named region last, as Other. */
export function timeZoneRegions(choices: readonly TimeZoneChoice[]): TimeZoneRegion[] {
	const byPlace = [...choices].sort((one, other) => one.place.localeCompare(other.place));
	const regions = NAMED_REGIONS.map(([prefix, name]) => ({
		name,
		choices: byPlace.filter((choice) => choice.zone.startsWith(`${prefix}/`)),
	}));
	const named = new Set(regions.flatMap((region) => region.choices));
	const others = byPlace.filter((choice) => !named.has(choice));
	return [...regions, { name: OTHER_REGION, choices: others }].filter(
		(region) => region.choices.length > 0,
	);
}

/** The place a zone is named for: its last part, "Los Angeles" for America/Los_Angeles. */
export function timeZonePlace(zone: string): string {
	// Etc/GMT+5 is five hours west of UTC. Its last segment would suggest the opposite.
	if (zone.startsWith("Etc/GMT")) return utcOffset(zone, new Date());
	return (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
}

/** How far `zone` is from UTC at `now`: "UTC+11", "UTC-2:30", or "UTC" itself. */
function utcOffset(zone: string, now: Date): string {
	const offset = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
		.formatToParts(now)
		.find((part) => part.type === "timeZoneName")?.value;
	// Some runtimes write no offset as "GMT", others as "GMT+0".
	return offset ? offset.replace("GMT", "UTC").replace(/^UTC\+0$/, "UTC") : "";
}
