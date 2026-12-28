import {
	prepareCommit,
	prepareReveal,
	type RelevanceRound,
} from "@truth-post/sdk";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Address, formatUnits, type Hex, isAddressEqual } from "viem";
import { useShell } from "../shell/index.ts";
import { Button, Hash, Notice, Time } from "../ui/index.ts";
import { report, reportDigits } from "./amounts.ts";
import { ballotRef, verifyOpening } from "./ballot.ts";
import { Input } from "./Fields.tsx";
import { fieldNames, problem, value } from "./input.ts";
import {
	createOpening,
	exportNonce,
	exportOpening,
	importOpening,
	type Opening,
	type OpeningRef,
	readOpening,
	type SealRef,
	saveOpening,
} from "./openings.ts";
import { Action } from "./Transaction.tsx";

const formNames = fieldNames("score", "backup", "passphrase");

type Context = { round: RelevanceRound; account: Address };
const scoreText = (vote: Opening) =>
	formatUnits(BigInt(vote.score), reportDigits);

function Warning({ round }: { round: RelevanceRound }) {
	return (
		<Notice tone="caution" title="Keep the score and salt private">
			Losing them means you cannot reveal: you forfeit the remaining lock for
			this round to the pool and lose the fee. Sharing before the reveal
			deadline exposes you to a leak report, additional confiscation and fee
			diversion. Reveal from <Time seconds={round.commitClosesAt} /> until just
			before <Time seconds={round.revealClosesAt} />.
		</Notice>
	);
}

export function Voting({
	round,
	account,
	phase,
}: Context & { phase: "commit" | "reveal" }) {
	const { roundId } = round;
	const pending = useRef<Opening | undefined>(undefined);
	const commitment = round.commitments.find((entry) =>
		isAddressEqual(entry.curator, account),
	)?.commitmentHash;
	if (
		round.revealedScores.some((entry) => isAddressEqual(entry.curator, account))
	)
		return <p>Score revealed. There is no further vote for this round.</p>;
	if (commitment)
		return (
			<Recovery
				key={commitment}
				round={round}
				account={account}
				commitment={commitment}
				canReveal={phase === "reveal"}
			/>
		);
	if (phase === "reveal")
		return (
			<p>
				No commitment recorded for this account. You cannot reveal without a
				prior commitment. Refresh if your transaction was just confirmed.
			</p>
		);
	return (
		<div className="stack">
			<Warning round={round} />
			<Action
				label="Commit score"
				primary
				build={({ deployment, data }) => {
					const input = value(data, formNames.score);
					const score = report(input);
					const vote =
						pending.current?.score === score
							? pending.current
							: createOpening(input);
					pending.current = vote;
					const ref = ballotRef({ deployment, roundId, account }, vote);
					return {
						call: prepareCommit({
							deployment,
							roundId,
							commitment: ref.commitment,
						}),
						beforeSigning: () => saveOpening(ref, vote),
						review: (
							<>
								<p>
									Round #{String(roundId)} · Seal your score of{" "}
									{scoreText(vote)} for every seat. Only the hash goes on chain.
									You cannot change your score.
								</p>
								<Hash value={ref.commitment} full />
								<p>
									This browser stores the encrypted opening before signing.
									Export a backup after confirmation. Clearing site data or
									using private browsing can destroy it.
								</p>
								<Warning round={round} />
							</>
						),
						result: (
							<>
								<p>
									Committed. Back up the opening now and return to reveal before{" "}
									<Time seconds={round.revealClosesAt} />.
								</p>
								<Backup openingRef={ref} vote={vote} />
							</>
						),
					};
				}}
			>
				<Input
					label="Relevance score"
					name={formNames.score}
					autoComplete="off"
					inputMode="decimal"
					hint={`0 through 1, in steps of ${formatUnits(1n, reportDigits)}. Your device generates a random salt.`}
				/>
			</Action>
		</div>
	);
}

function Recovery({
	round,
	account,
	commitment,
	canReveal,
}: Context & { commitment: Hex; canReveal: boolean }) {
	const { config } = useShell();
	const { roundId } = round;
	const [vote, setVote] = useState<Opening>();
	const [error, setError] = useState("");
	const [loading, setLoading] = useState(true);
	const [restoring, setRestoring] = useState(false);
	const ref = useMemo(
		() => ({
			deploymentId: config.deploymentId,
			roundId,
			account,
			commitment,
		}),
		[config.deploymentId, roundId, account, commitment],
	);
	useEffect(() => {
		let active = true;
		readOpening(ref)
			.then((stored) => {
				if (!active || !stored) return;
				verifyOpening(
					{ deployment: config, roundId, account },
					commitment,
					stored,
				);
				setVote(stored);
			})
			.catch((cause) => {
				if (active) setError(problem(cause));
			})
			.finally(() => {
				if (active) setLoading(false);
			});
		return () => {
			active = false;
		};
	}, [config, roundId, account, commitment, ref]);
	async function restore(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = event.currentTarget;
		const fields = new FormData(form);
		setError("");
		setRestoring(true);
		try {
			const file = fields.get(formNames.backup);
			if (!(file instanceof File) || !file.size)
				throw new Error("Choose an encrypted opening backup.");
			const recovered = await importOpening(
				ref,
				await file.text(),
				String(fields.get(formNames.passphrase)),
			);
			verifyOpening(
				{ deployment: config, roundId, account },
				commitment,
				recovered,
			);
			await saveOpening(ref, recovered);
			form.reset();
			setVote(recovered);
		} catch (cause) {
			setError(problem(cause));
		} finally {
			setRestoring(false);
		}
	}
	if (loading) return <p role="status">Checking the opening on this device…</p>;
	return (
		<div className="stack">
			<Warning round={round} />
			{error && <p role="alert">{error}</p>}
			{vote ? (
				<>
					<p>
						The saved opening matches your commitment for round #
						{String(roundId)}.
					</p>
					{canReveal && (
						<Action
							label="Reveal score"
							primary
							build={({ deployment }) => {
								verifyOpening(
									{ deployment, roundId, account },
									commitment,
									vote,
								);
								return {
									call: prepareReveal({
										deployment,
										roundId,
										reportThousandths: vote.score,
										salt: vote.salt,
									}),
									review: (
										<p>
											Publish score {scoreText(vote)} and its salt permanently
											for round #{String(roundId)}. The node will see them
											during simulation. Under the provisional leak rule,
											another party can try to register first if it sees the
											opening before inclusion. Missing the deadline instead
											forfeits your remaining lock.
										</p>
									),
									result:
										"Score revealed. Fee eligibility depends on quorum and any qualifying leak report. Coherence settlement waits for appeal finality.",
								};
							}}
						/>
					)}
					<Backup openingRef={ref} vote={vote} />
				</>
			) : (
				<form onSubmit={restore}>
					<p>
						No usable opening on this device. Restore your encrypted backup for
						this account and round.
					</p>
					<Input label="Encrypted backup" name={formNames.backup} type="file" />
					<Input
						label="Backup passphrase"
						name={formNames.passphrase}
						type="password"
						autoComplete="off"
					/>
					<Button type="submit" disabled={restoring}>
						Restore opening
					</Button>
				</form>
			)}
		</div>
	);
}

export function Backup(
	props:
		| {
				openingRef: OpeningRef;
				vote: Opening;
		  }
		| { sealRef: SealRef },
) {
	const [error, setError] = useState("");
	const [saving, setSaving] = useState(false);
	async function download(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		setSaving(true);
		setError("");
		const form = event.currentTarget;
		const passphrase = String(new FormData(form).get(formNames.passphrase));
		try {
			const data =
				"sealRef" in props
					? await exportNonce(props.sealRef, passphrase)
					: await exportOpening(props.openingRef, props.vote, passphrase);
			const href = URL.createObjectURL(
				new Blob([data], { type: "application/json" }),
			);
			const anchor = document.createElement("a");
			anchor.href = href;
			anchor.download =
				"sealRef" in props
					? `seal-${props.sealRef.roundId}-${props.sealRef.seal}.json`
					: `opening-${props.openingRef.roundId}-${props.openingRef.account}.json`;
			anchor.click();
			window.setTimeout(() => URL.revokeObjectURL(href));
			form.reset();
		} catch (cause) {
			setError(problem(cause));
		} finally {
			setSaving(false);
		}
	}
	return (
		<form onSubmit={download}>
			<Input
				label="Backup passphrase"
				name={formNames.passphrase}
				type="password"
				autoComplete="new-password"
				hint="Use a unique passphrase. Store it separately from the downloaded file. There is no recovery service."
			/>
			{error && <p role="alert">{error}</p>}
			<Button type="submit" disabled={saving}>
				Export encrypted backup
			</Button>
		</form>
	);
}
