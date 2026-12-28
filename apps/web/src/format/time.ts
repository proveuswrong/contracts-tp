import {
	optionalTime,
	SECONDS_PER_DAY,
	SECONDS_PER_HOUR,
} from "@truth-post/sdk";

const MS_PER_SECOND = 1000n;

const DATE_TIME = new Intl.DateTimeFormat(undefined, {
	year: "numeric",
	month: "short",
	day: "numeric",
	hour: "2-digit",
	minute: "2-digit",
	timeZoneName: "short",
});

const dateOf = (seconds: bigint) => new Date(Number(seconds * MS_PER_SECOND));

export type ChainTime = { readonly iso: string; readonly text: string };

/**
 * A chain timestamp (seconds since the Unix epoch) as an ISO instant and in the reader's locale and
 * time zone, or null where the time is unset, which contracts store as zero.
 */
export function chainTime(seconds: bigint | null): ChainTime | null {
	const set = seconds === null ? null : optionalTime(seconds);
	if (set === null) return null;
	const date = dateOf(set);
	return { iso: date.toISOString(), text: DATE_TIME.format(date) };
}

/** Formats an ISO 8601 instant, such as an indexer's last sync time, like other timestamps. */
export function formatIsoTimestamp(iso: string): string {
	return DATE_TIME.format(new Date(iso));
}

const SECONDS_PER_MINUTE = 60n;
const SECONDS_PER = {
	day: SECONDS_PER_DAY,
	hour: SECONDS_PER_HOUR,
	minute: SECONDS_PER_MINUTE,
	second: 1n,
} as const;

const counted = (count: bigint, unit: string) =>
	`${count} ${unit}${count === 1n ? "" : "s"}`;

/** A duration in whole units, largest first, e.g. "1 day 2 hours"; exact, never rounded. */
export function formatDuration(seconds: bigint): string {
	const parts: string[] = [];
	let rest = seconds;
	for (const [unit, size] of Object.entries(SECONDS_PER)) {
		const count = rest / size;
		rest %= size;
		const isSmallest = size === SECONDS_PER.second;
		if (count > 0n || (isSmallest && parts.length === 0))
			parts.push(counted(count, unit));
	}
	return parts.join(" ");
}
