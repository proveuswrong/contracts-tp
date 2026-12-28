import { formatTimestamp, toIso } from "../format/time.ts";

export function Time({ seconds }: { seconds: bigint }) {
	return <time dateTime={toIso(seconds)}>{formatTimestamp(seconds)}</time>;
}
