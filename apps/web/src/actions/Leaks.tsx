import {
	computeLeakSealHash,
	prepareOpenSealedLeak,
	prepareRegisterSealedLeak,
	prepareReportLeakOpenly,
} from "@truth-post/sdk";
import { useState } from "react";
import { isAddressEqual } from "viem";
import type { SlotProps } from "../shell/index.ts";
import { Field, Notice, Time } from "../ui/index.ts";
import { report } from "./amounts.ts";
import { verifyOpening } from "./ballot.ts";
import { Input } from "./Fields.tsx";
import { address, fieldNames, hashBytes, isHashInput, value } from "./input.ts";
import { Action } from "./Transaction.tsx";

const formNames = fieldNames("accused", "score", "salt", "nonce", "reporter");

function bytes32(input: string) {
	if (!isHashInput(input))
		throw new Error(
			`Enter exactly ${hashBytes} bytes as hexadecimal, starting with 0x.`,
		);
	return input;
}

const prove = "Open a sealed report";
const register = "Register a sealed report";
const disclose = "Report openly";
export function LeakReport({
	round,
	detail,
	proofOnly,
}: SlotProps["round.actions"] & { proofOnly: boolean }) {
	const [selection, setSelection] = useState(disclose);
	const mode = proofOnly ? prove : selection;
	const { roundId } = round;
	return (
		<details>
			<summary>Report a leak</summary>
			<Notice tone="caution" title="Provisional leak rule">
				Register before <Time seconds={round.revealClosesAt} /> and before the
				first included disclosure. Open sealed proof before{" "}
				<Time seconds={round.proofClosesAt} />. Earliest qualifying registration
				wins. Inclusion order does not prevent someone from copying a pending
				disclosure.
			</Notice>
			{!proofOnly && (
				<Field label="Reporting method">
					{(control) => (
						<select
							{...control}
							value={mode}
							onChange={(e) => setSelection(e.currentTarget.value)}
						>
							{[disclose, register, prove].map((name) => (
								<option key={name}>{name}</option>
							))}
						</select>
					)}
				</Field>
			)}
			<Action
				label={mode === disclose ? "Report leak" : mode}
				build={({ account, deployment, data }) => {
					const accused = address(value(data, formNames.accused));
					const commitment = round.commitments.find((item) =>
						isAddressEqual(item.curator, accused),
					)?.commitmentHash;
					if (!commitment)
						throw new Error(
							"No commitment found for that curator in this round.",
						);
					const salt = bytes32(value(data, formNames.salt));
					const reportThousandths = report(value(data, formNames.score));
					verifyOpening({ account: accused, deployment, roundId }, commitment, {
						salt,
						score: reportThousandths,
					});
					const input = {
						deployment,
						roundId,
						accused,
						salt,
						reportThousandths,
					};
					function leakCall() {
						if (mode === disclose) return prepareReportLeakOpenly(input);
						const sealNonce = bytes32(value(data, formNames.nonce));
						if (mode === prove)
							return prepareOpenSealedLeak({
								...input,
								reporter: address(value(data, formNames.reporter)),
								sealNonce,
							});
						const seal = computeLeakSealHash({
							...input,
							reporter: account,
							sealNonce,
							engine: deployment.addresses.relevanceEngine,
							chainId: deployment.chainId,
						});
						return prepareRegisterSealedLeak({
							deployment,
							roundId,
							accused,
							seal,
						});
					}
					const policy = detail.pool.relevanceParams;
					const weight = round.draftedCurators.find((item) =>
						isAddressEqual(item.curator, accused),
					)?.weight;
					const cap =
						weight !== undefined
							? weight * BigInt(policy.leakSlashMultiplier)
							: undefined;
					return {
						call: leakCall(),
						review: (
							<>
								<p>
									Round #{String(roundId)} · {mode} against{" "}
									<code>{accused}</code>.
								</p>
								<p>
									{mode === register
										? "Only the seal goes on chain now. Keep the leaked opening and your secret nonce. Without them you cannot prove the report."
										: "This makes the score and salt public. The first accepted proof confiscates tokens immediately, from the unlocked deposit first and then this round’s lock."}
								</p>
								<p>
									The earliest qualifying reporter receives{" "}
									{cap !== undefined
										? `up to ${cap} smallest token units`
										: "the confiscated utility tokens"}{" "}
									plus any earned service fee for that curator. No reward is
									guaranteed.
								</p>
							</>
						),
						result:
							mode === register
								? "Seal registered. Open it before the proof cutoff."
								: "Leak proof recorded. The final recipient depends on registration order.",
					};
				}}
			>
				<Input label="Accused curator" name={formNames.accused} />
				<Input
					label="Leaked score"
					name={formNames.score}
					autoComplete="off"
					inputMode="decimal"
				/>
				<Input
					label="Leaked salt"
					name={formNames.salt}
					type="password"
					autoComplete="off"
				/>
				{mode !== disclose && (
					<Input
						label="Secret seal nonce"
						name={formNames.nonce}
						type="password"
						autoComplete="off"
						hint={`Use a fresh random ${hashBytes}-byte hex value. Keep it safely with the leaked opening until proof.`}
					/>
				)}
				{mode === prove && (
					<Input
						label="Original reporter"
						name={formNames.reporter}
						hint="The reporter bound into the registered seal, not necessarily the caller."
					/>
				)}
			</Action>
		</details>
	);
}
