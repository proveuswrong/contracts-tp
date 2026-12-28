import { type ClaimDetail, isMainFeedEligible } from "@truth-post/sdk";
import { SCORE_ORIGIN_LABEL } from "../../copy/round.ts";
import { CONFIDENCE_DISCLAIMER, CONFIDENCE_SCORE } from "../../copy/score.ts";
import { Link } from "../../router/Router.tsx";
import { roundPath } from "../../routes.ts";
import {
	ClaimScore,
	ConfidenceValue,
	DefinitionList,
	EthAmount,
	FractionValue,
	Section,
	Time,
} from "../../ui/index.ts";

const ACCRUAL_LABEL = {
	Accruing: "Accruing while the claim is live and unchallenged",
	Paused:
		"Paused: the claim is under dispute, pending an edit or pending withdrawal",
	Terminated: "Frozen: the claim is no longer live",
} as const;

export function ScoresSection({ detail }: { detail: ClaimDetail }) {
	const { claim, confidence } = detail;
	const current = claim.revisions.find(
		(revision) => revision.revision === claim.currentRevision,
	);
	const percentile = isMainFeedEligible(claim)
		? confidence.displayPercentile
		: null;
	return (
		<Section title="Scores">
			<div className="columns">
				<div>
					<h3>Relevance of revision {claim.currentRevision}</h3>
					<p className="figure-big">
						<ClaimScore claim={claim} score={claim.relevanceScore} />
					</p>
					{current?.adoptedScoreOrigin ? (
						<p className="figure-caption">
							{SCORE_ORIGIN_LABEL[current.adoptedScoreOrigin]}
							{current.adoptedRoundId !== null ? (
								<>
									{" "}
									(
									<Link
										to={roundPath(
											claim.poolId,
											claim.claimId,
											current.adoptedRoundId,
										)}
									>
										round {current.adoptedRoundId.toString()}
									</Link>
									).
								</>
							) : (
								"."
							)}
						</p>
					) : (
						<p className="figure-caption">
							This revision has no adopted score of its own. Scores of earlier
							revisions stay with those revisions and are never carried over.
						</p>
					)}
					{claim.nextRelevanceRoundAt !== null ? (
						<p className="meta">
							Next scheduled relevance round:{" "}
							<Time seconds={claim.nextRelevanceRoundAt} />
						</p>
					) : null}
				</div>
				<div>
					<h3>{CONFIDENCE_SCORE}</h3>
					<p className="figure-big">
						<ConfidenceValue integral={confidence.confidenceIntegral} />
					</p>
					<DefinitionList
						compact
						items={[
							{
								term: "Accrual",
								detail: ACCRUAL_LABEL[confidence.accrualState],
							},
							{
								term: "Percentile in this pool",
								detail: percentile ? (
									<FractionValue value={percentile} />
								) : (
									"Shown only while the claim is in the main feed"
								),
							},
							{
								term: "Author bond",
								detail: <EthAmount wei={claim.authorBondWei} />,
							},
						]}
					/>
					<p className="figure-caption">{CONFIDENCE_DISCLAIMER}</p>
				</div>
			</div>
		</Section>
	);
}

export function BondSection({ detail }: { detail: ClaimDetail }) {
	const { claim } = detail;
	return (
		<Section title="Bond">
			<DefinitionList
				items={[
					{
						term: "Current bond",
						detail: <EthAmount wei={claim.authorBondWei} />,
					},
					...(claim.pendingBondAdjustmentWei !== null &&
					claim.bondAdjustmentEffectiveAt !== null
						? [
								{
									term: "Pending adjustment",
									detail: (
										<>
											<EthAmount wei={claim.pendingBondAdjustmentWei} /> takes
											effect <Time seconds={claim.bondAdjustmentEffectiveAt} />
										</>
									),
								},
							]
						: []),
					...(claim.withdrawalAvailableAt !== null
						? [
								{
									term: "Withdrawal available",
									detail: <Time seconds={claim.withdrawalAvailableAt} />,
								},
							]
						: []),
				]}
			/>
		</Section>
	);
}
