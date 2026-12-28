import { classes } from "./classes.ts";

const LEADING = 6;
const TRAILING = 4;
const ELLIPSIS = "…";

function shortenIdentifier(value: string): string {
	const savesSpace = value.length > LEADING + ELLIPSIS.length + TRAILING;
	return savesSpace
		? `${value.slice(0, LEADING)}${ELLIPSIS}${value.slice(-TRAILING)}`
		: value;
}

export function Hash({
	value,
	label,
	full = false,
}: {
	value: string;
	label?: string;
	full?: boolean;
}) {
	return (
		<code className={classes("hash", full && "hash--full")} title={value}>
			{label ? <span className="visually-hidden">{label}: </span> : null}
			{full ? (
				value
			) : (
				<>
					<span aria-hidden="true">{shortenIdentifier(value)}</span>
					<span className="visually-hidden">{value}</span>
				</>
			)}
		</code>
	);
}
