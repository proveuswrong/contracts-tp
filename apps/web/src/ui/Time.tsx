import { chainTime } from "../format/time.ts";

const TIME_NOT_RECORDED = "time not recorded";

/** A chain timestamp; an unset one reads as not recorded, never as the Unix epoch. */
export function Time({ seconds }: { seconds: bigint | null }) {
	const time = chainTime(seconds);
	if (time === null) return <span className="meta">{TIME_NOT_RECORDED}</span>;
	return <time dateTime={time.iso}>{time.text}</time>;
}
