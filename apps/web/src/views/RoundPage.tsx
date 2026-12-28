import {
	type AppealChain,
	type AppealChainStatus,
	type AppealLevel,
	type AppealPosition,
	type ClaimDetail,
	RELEVANCE_QUORUM_DENOMINATOR,
	RELEVANCE_QUORUM_NUMERATOR,
	type RelevanceRound,
	WAD,
} from "@truth-post/sdk";
import { useId } from "react";
import {
	APPEAL_LEVEL_STATUS,
	describeCancelReason,
	ROUND_PHASES,
	ROUND_STATUS,
	ROUND_STEP_LABEL,
	type RoundStep,
	SCORE_ORIGIN_LABEL,
} from "../copy/round.ts";
import { Link, type RouteProps } from "../router/Router.tsx";
import {
	appealLevelAnchor,
	claimPath,
	PARAM,
	parseId,
	roundPath,
} from "../routes.ts";
import { Slot } from "../shell/actionMount.tsx";
import { DataSources } from "../shell/DataSources.tsx";
import { useShell } from "../shell/ShellContext.tsx";
import { useRead } from "../shell/useRead.ts";
import {
	DefinitionList,
	EthAmount,
	FractionValue,
	RelevanceScore,
	RoundScore,
	Section,
	StatusBadge,
	Time,
	Timeline,
	type TimelineStep,
} from "../ui/index.ts";
import { Loading, NotFound, ReadFailure } from "./ReadFailure.tsx";

const DEADLINE_NOT_SET_BEFORE_DRAFT = 0n;

function phaseDeadlines(
	round: RelevanceRound,
): readonly (readonly [RoundStep, bigint])[] {
	if (round.commitClosesAt === DEADLINE_NOT_SET_BEFORE_DRAFT) return [];
	return [
		["CommitOpen", round.commitClosesAt],
		["RevealOpen", round.revealClosesAt],
		["Scoring", round.proofClosesAt],
	];
}

function roundSteps(round: RelevanceRound): TimelineStep[] {
	const currentIndex = ROUND_PHASES.findIndex(
		(phase) => phase === round.status,
	);
	const deadline = new Map(phaseDeadlines(round));
	return ROUND_PHASES.map((phase, index) => {
		const closes = deadline.get(phase);
		const finished = round.status === "Finalized" && phase === "Finalized";
		const state: TimelineStep["state"] =
			index < currentIndex || finished
				? "done"
				: index === currentIndex
					? "current"
					: "upcoming";
		return {
			key: phase,
			label: ROUND_STEP_LABEL[phase],
			state,
			...(closes !== undefined
				? {
						when: (
							<>
								Closes <Time seconds={closes} />
							</>
						),
					}
				: {}),
			...(phase === "Finalized" && round.finalizedAt !== null
				? { when: <Time seconds={round.finalizedAt} /> }
				: {}),
		};
	});
}

function CancelledLifecycle({ round }: { round: RelevanceRound }) {
	if (phaseDeadlines(round).length === 0) {
		return (
			<p>
				The round was cancelled before curators were drafted, so it never had
				commit, reveal or proof deadlines.
			</p>
		);
	}
	return (
		<>
			<p>The round's scheduled deadlines were:</p>
			<DefinitionList
				compact
				items={phaseDeadlines(round).map(([phase, closes]) => ({
					term: `${ROUND_STEP_LABEL[phase]} closes`,
					detail: <Time seconds={closes} />,
				}))}
			/>
		</>
	);
}

const APPEAL_CHAIN_STATUS_LABEL: Readonly<Record<AppealChainStatus, string>> = {
	Open: "Open",
	Finalized: "Final",
	CancelledPreContest: "Cancelled before contest",
};

function wadFraction(value: bigint) {
	return { numerator: value, denominator: WAD };
}

function RoundBreakdown({ round }: { round: RelevanceRound }) {
	const draftedSeats = round.draftedCurators.reduce(
		(sum, seat) => sum + seat.seats,
		0,
	);
	const revealedSeats = round.revealedScores.reduce(
		(sum, score) => sum + score.seats,
		0,
	);
	return (
		<DefinitionList
			items={[
				{
					term: "Issued score",
					detail: <RoundScore round={round} label="Score" />,
				},
				{
					term: "Seat-weighted mean of reveals",
					detail: round.meanScore ? (
						<FractionValue value={round.meanScore} />
					) : (
						"Not computed"
					),
				},
				{
					term: "Dispersion (standard deviation)",
					detail:
						round.stdDevWad !== null ? (
							<FractionValue value={wadFraction(round.stdDevWad)} />
						) : (
							"Not computed"
						),
				},
				{
					term: "Dispersion floor",
					detail: <FractionValue value={wadFraction(round.epsilonSigmaWad)} />,
				},
				{
					term: "Seats",
					detail: `${revealedSeats} of ${draftedSeats} drafted seats revealed (target ${round.targetRoundSize}). Quorum: valid reveals for at least ${RELEVANCE_QUORUM_NUMERATOR} in ${RELEVANCE_QUORUM_DENOMINATOR} drafted seats.`,
				},
				{
					term: "Curators drafted",
					detail: `${round.draftedCurators.length}`,
				},
				{ term: "Commitments", detail: `${round.commitments.length}` },
				{
					term: "Coherent curators",
					detail: `${round.coherentCurators.length}`,
				},
				{
					term: "Pre-reveal leak reports",
					detail: `${round.preRevealLeakReports.length}`,
				},
				{
					term: "Service budget reserved",
					detail: <EthAmount wei={round.reservedRoundRewardWei} />,
				},
				{
					term: "Service fees assigned",
					detail: (
						<>
							<EthAmount wei={round.rewardSummary.totalEthServiceFeesWei} />
							<span className="meta">
								{" "}
								Each timely valid revealer's fee, or its leak reporter's where a
								pre-reveal leak was proved.
							</span>
						</>
					),
				},
				{ term: "Snapshot block", detail: round.snapshotBlock.toString() },
			]}
		/>
	);
}

function PositionRow({
	detail,
	round,
	chain,
	level,
	position,
}: {
	detail: ClaimDetail;
	round: RelevanceRound;
	chain: AppealChain;
	level: AppealLevel;
	position: AppealPosition;
}) {
	return (
		<li className="card">
			<p className="cluster">
				<span>
					Position proposing <FractionValue value={position.proposedScore} />
				</span>
				{position.fullyFunded ? (
					<StatusBadge tone="info" label="Fully funded" />
				) : null}
				{position.cancelled ? (
					<StatusBadge tone="neutral" label="Cancelled" />
				) : null}
			</p>
			<label className="meta">
				Funding <EthAmount wei={position.fundedWei} /> of{" "}
				<EthAmount wei={position.targetWei} />
				<progress
					max={position.targetWei.toString()}
					value={position.fundedWei.toString()}
				/>
			</label>
			<p className="meta">
				{position.contributions.length}{" "}
				{position.contributions.length === 1 ? "contribution" : "contributions"}
				{position.payoutAllocationWei !== null ? (
					<>
						; payout allocation <EthAmount wei={position.payoutAllocationWei} />
					</>
				) : null}
			</p>
			<Slot
				name="appeal.position"
				props={{ detail, round, chain, level, position }}
			/>
		</li>
	);
}

function AppealLevelCard({
	detail,
	round,
	chain,
	level,
}: {
	detail: ClaimDetail;
	round: RelevanceRound;
	chain: AppealChain;
	level: AppealLevel;
}) {
	const { claim } = detail;
	const outcome = APPEAL_LEVEL_STATUS[level.levelStatus];
	const titleId = useId();
	return (
		<li
			id={appealLevelAnchor(level.level)}
			className="card"
			aria-labelledby={titleId}
		>
			<h3 id={titleId}>
				Appeal level {level.level}{" "}
				<StatusBadge tone={outcome.tone} label={outcome.label} />
			</h3>
			<p className="meta">{outcome.explanation}</p>
			<DefinitionList
				compact
				items={[
					{
						term: "Ruling under appeal",
						detail: (
							<Link
								to={roundPath(
									claim.poolId,
									claim.claimId,
									level.referencedRoundId,
								)}
							>
								Round {level.referencedRoundId.toString()}
							</Link>
						),
					},
					{
						term: "Admission closes",
						detail: <Time seconds={level.admissionClosesAt} />,
					},
					{
						term: "Funding closes",
						detail: <Time seconds={level.fundingClosesAt} />,
					},
					{
						term: "Funding target per position",
						detail: <EthAmount wei={level.positionTargetWei} />,
					},
					{
						term: "Planned appeal jury",
						detail: `${level.plannedJurySize} seats`,
					},
					{
						term: "Maximum jury fee",
						detail: <EthAmount wei={level.maxFeeWei} />,
					},
					...(level.netPotWei !== null
						? [
								{
									term: "Net pot",
									detail: <EthAmount wei={level.netPotWei} />,
								},
							]
						: []),
				]}
			/>
			{level.positions.length > 0 ? (
				<ul
					className="card-list"
					aria-label={`Score positions at level ${level.level}`}
				>
					{level.positions.map((position) => (
						<PositionRow
							key={position.positionId.toString()}
							detail={detail}
							round={round}
							chain={chain}
							level={level}
							position={position}
						/>
					))}
				</ul>
			) : (
				<p>No score position has been proposed at this level.</p>
			)}
			<Slot name="appeal.actions" props={{ detail, round, chain, level }} />
		</li>
	);
}

function AppealChainSection({
	detail,
	round,
	chain,
}: {
	detail: ClaimDetail;
	round: RelevanceRound;
	chain: AppealChain;
}) {
	return (
		<Section title={`Appeal chain ${chain.chainId.toString()}`}>
			<DefinitionList
				compact
				items={[
					{
						term: "Status",
						detail: APPEAL_CHAIN_STATUS_LABEL[chain.status],
					},
					{
						term: "Final score",
						detail:
							chain.status === "Open" && chain.terminalScore === null ? (
								"Not settled while the appeal chain is open"
							) : (
								<>
									<RelevanceScore
										score={chain.terminalScore}
										label="Score"
										final={chain.status !== "Open"}
									/>
									{chain.terminalScoreOrigin ? (
										<span className="meta">
											{" "}
											{SCORE_ORIGIN_LABEL[chain.terminalScoreOrigin]}.
										</span>
									) : null}
								</>
							),
					},
					...(chain.finalizedAt !== null
						? [
								{
									term: "Settled",
									detail: <Time seconds={chain.finalizedAt} />,
								},
							]
						: []),
				]}
			/>
			<ol className="card-list">
				{chain.levels.map((level) => (
					<AppealLevelCard
						key={level.level}
						detail={detail}
						round={round}
						chain={chain}
						level={level}
					/>
				))}
			</ol>
		</Section>
	);
}

function chainsForRound(
	detail: ClaimDetail,
	round: RelevanceRound,
): AppealChain[] {
	return detail.appealChains.filter(
		(chain) =>
			chain.originRoundId === round.roundId ||
			chain.chainId === round.appealChainId,
	);
}

export function RoundPage({ params }: RouteProps) {
	const { config } = useShell();
	const poolId = parseId(params[PARAM.pool]);
	const claimId = parseId(params[PARAM.claim]);
	const roundId = parseId(params[PARAM.round]);
	const detail = useRead(
		(source) =>
			poolId === null || claimId === null
				? Promise.resolve(null)
				: source.getClaim(poolId, claimId, config.deploymentId),
		[poolId, claimId, config.deploymentId],
	);
	if (detail.state === "loading") return <Loading what="round" />;
	if (detail.state === "error")
		return <ReadFailure error={detail.error} what="The round" />;
	const data = detail.data;
	const round = data?.rounds.find((candidate) => candidate.roundId === roundId);
	if (!data || !round)
		return <NotFound what="Round" provenance={detail.provenance} />;
	const status = ROUND_STATUS[round.status];
	return (
		<div aria-busy={detail.refreshing}>
			<DataSources answer={detail} asOfBlock={data.currentBlock} />
			<header className="page-header">
				<p className="kicker">
					<Link to={claimPath(round.poolId, round.claimId)}>
						Claim {round.claimId.toString()}
					</Link>{" "}
					· Revision {round.revision}
				</p>
				<h1>
					{round.isAppeal
						? `Appeal jury round ${round.roundId}`
						: `Relevance round ${round.roundId}`}
				</h1>
				<p>
					<StatusBadge tone={status.tone} label={status.label} />
				</p>
				<p className="meta">
					{status.explanation}
					{round.cancelReason
						? ` Reason: ${describeCancelReason(round.cancelReason)}.`
						: null}
				</p>
			</header>
			<Section title="Lifecycle">
				{round.status === "Cancelled" ? (
					<CancelledLifecycle round={round} />
				) : (
					<Timeline
						label={`Round ${round.roundId.toString()} lifecycle`}
						steps={roundSteps(round)}
					/>
				)}
			</Section>
			<Section title="Breakdown">
				<RoundBreakdown round={round} />
			</Section>
			<Slot name="round.actions" props={{ detail: data, round }} />
			{chainsForRound(data, round).map((chain) => (
				<AppealChainSection
					key={chain.chainId.toString()}
					detail={data}
					round={round}
					chain={chain}
				/>
			))}
		</div>
	);
}
