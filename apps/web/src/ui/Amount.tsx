import { formatUnits } from "@truth-post/sdk";
import { etherUnits } from "viem";
import { ETHER_SYMBOL, WEI_SYMBOL } from "../copy/score.ts";

/**
 * An exact amount of `unit`, given in base units with `decimals` places; the title and the
 * machine-readable value keep the raw base-unit integer.
 */
export function UnitAmount({
	value,
	decimals,
	unit,
	baseUnit,
}: {
	value: bigint;
	decimals: number;
	unit: string;
	baseUnit: string;
}) {
	return (
		<data
			className="amount"
			value={value.toString()}
			title={`${value.toString()} ${baseUnit}`}
		>
			{formatUnits(value, decimals)}
			<span className="amount__unit"> {unit}</span>
		</data>
	);
}

export function EthAmount({ wei }: { wei: bigint }) {
	return (
		<UnitAmount
			value={wei}
			decimals={etherUnits.wei}
			unit={ETHER_SYMBOL}
			baseUnit={WEI_SYMBOL}
		/>
	);
}

export function TokenAmount({
	amount,
	symbol,
	decimals,
}: {
	amount: bigint;
	symbol: string;
	decimals: number;
}) {
	return (
		<UnitAmount
			value={amount}
			decimals={decimals}
			unit={symbol}
			baseUnit="smallest units"
		/>
	);
}
