import { Schema } from "effect";

/** Longer than any IANA name, short enough that nothing slow runs on a long one. */
const MAX_TIMEZONE_CHARACTERS = 100;

/**
 * A named IANA time zone, such as `Australia/Sydney`. Scheduled work needs
 * the zone's calendar rules across changes to its UTC offset.
 */
export const timeZoneSchema = Schema.String.check(
	Schema.isMaxLength(MAX_TIMEZONE_CHARACTERS),
	Schema.isPattern(/^[A-Za-z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+)*$/),
	Schema.makeFilter(isTimeZone, { message: "Expected an IANA time zone" }),
);
export type TimeZone = typeof timeZoneSchema.Type;

/** The calendar for work without a local time zone. */
export const DEFAULT_TIME_ZONE = "UTC";

function isTimeZone(zone: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}
