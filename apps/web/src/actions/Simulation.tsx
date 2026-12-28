import {
	type Dispute,
	mockRulings as outcomes,
	prepareAdvancePhase,
	prepareAppeal,
	prepareExecuteRuling,
	prepareGiveRuling,
	prepareSetPaidShares,
} from "@truth-post/sdk";
import type { ReactNode } from "react";
import { Field, Notice } from "../ui/index.ts";
import { integer } from "./amounts.ts";
import { Input } from "./Fields.tsx";
import { fieldNames, value } from "./input.ts";
import { Action, useActions } from "./Transaction.tsx";

const formNames = fieldNames("ruling", "window", "authorMet", "challengerMet");

export function Simulation({
	dispute,
	reviewPrice,
}: {
	dispute: Dispute;
	reviewPrice: () => ReactNode;
}) {
	const { now } = useActions();
	const { externalDisputeId, appealDeadline } = dispute;
	const phase =
		dispute.phase === "Appeal" &&
		appealDeadline !== null &&
		now !== undefined &&
		now >= appealDeadline
			? "Executable"
			: dispute.phase;
	const review = (
		<p>
			Local simulation only. Anyone can change this test dispute. This is not
			decentralized adjudication.
		</p>
	);
	const next = phase === "Evidence" ? "Commit" : "Reveal";
	return (
		<Notice tone="caution" title="Development simulation · mock arbitrator">
			<div className="stack">
				{review}
				<p>
					External case #{String(externalDisputeId)} · {phase}. Use Sync dispute
					to copy phase changes into the challenge record.
				</p>
				{(phase === "Evidence" || phase === "Commit") && (
					<Action
						label="Advance phase"
						build={({ deployment }) => ({
							call: prepareAdvancePhase({ deployment, externalDisputeId }),
							review: (
								<>
									{review}
									<p>
										Close {phase} and open {next}. Earlier submissions stop
										being accepted.
									</p>
								</>
							),
							result: `Simulation advanced to ${next}.`,
						})}
					/>
				)}
				{phase === "Reveal" && (
					<Action
						label="Give ruling"
						build={({ deployment, data }) => {
							const ruling = outcomes.find(
								(outcome) => outcome === value(data, formNames.ruling),
							);
							if (!ruling) throw new Error("Select a ruling.");
							const appealWindowSeconds = integer(
								value(data, formNames.window),
							);
							const opensAppeal = appealWindowSeconds > 0n;
							return {
								call: prepareGiveRuling({
									deployment,
									externalDisputeId,
									ruling,
									appealWindowSeconds,
								}),
								review: (
									<>
										{review}
										<p>
											Record {ruling}.{" "}
											{opensAppeal
												? `Open appeals for ${appealWindowSeconds} seconds.`
												: "Skip appeals permanently."}{" "}
											Execution is separate.
										</p>
									</>
								),
								result: opensAppeal
									? "Appeals open until the mock deadline."
									: "The simulated ruling is ready to execute.",
							};
						}}
					>
						<Field label="Ruling">
							{(control) => (
								<select
									{...control}
									name={formNames.ruling}
									defaultValue="ChallengeFailed"
								>
									{outcomes.map((option) => (
										<option key={option}>{option}</option>
									))}
								</select>
							)}
						</Field>
						<Input
							label="Appeal window (seconds)"
							name={formNames.window}
							hint="Zero skips appeals. Otherwise the window closes at its on-chain deadline."
							inputMode="numeric"
							defaultValue="0"
						/>
					</Action>
				)}
				{phase === "Appeal" && (
					<Action
						label="Simulate appeal"
						build={({ deployment }) => ({
							call: prepareAppeal({ deployment, externalDisputeId }),
							review: (
								<>
									{review}
									<p>
										Replace the pending ruling with another simulated evidence
										round. No mock fee is charged.
									</p>
								</>
							),
							result: "A new evidence round is open.",
						})}
					/>
				)}
				{phase === "Executable" && (
					<Action
						label="Execute ruling"
						build={({ deployment }) => ({
							call: prepareExecuteRuling({ deployment, externalDisputeId }),
							review: (
								<>
									{review}
									<p>
										Apply the mock verdict. Refusal leaves resolution to
										timeout.
									</p>
									{reviewPrice()}
								</>
							),
							result:
								"Mock ruling delivered. Check the challenge for the recorded outcome.",
						})}
					/>
				)}
				{phase !== "Finalized" && (
					<details>
						<summary>Simulate timeout payment obligations</summary>
						<Action
							label="Set simulated payments"
							build={({ deployment, data }) => {
								const authorMet = data.has(formNames.authorMet);
								const challengerMet = data.has(formNames.challengerMet);
								return {
									call: prepareSetPaidShares({
										deployment,
										externalDisputeId,
										authorMet,
										challengerMet,
									}),
									review: (
										<>
											{review}
											<p>
												Set test obligations: author{" "}
												{authorMet ? "paid" : "unpaid"}, challenger{" "}
												{challengerMet ? "paid" : "unpaid"}. This changes
												timeout resolution without transferring funds.
											</p>
										</>
									),
									result: "Simulated payment flags set.",
								};
							}}
						>
							<label>
								<input type="checkbox" name={formNames.authorMet} /> Author
								obligation met
							</label>
							<label>
								<input type="checkbox" name={formNames.challengerMet} />{" "}
								Challenger obligation met
							</label>
						</Action>
					</details>
				)}
			</div>
		</Notice>
	);
}
