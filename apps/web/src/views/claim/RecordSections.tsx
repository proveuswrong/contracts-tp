import {
	type ClaimDetail,
	type ClaimRevision,
	type EvidenceItem,
	isArchiveEligible,
} from "@truth-post/sdk";
import { useId } from "react";
import {
	describeCancelReason,
	ROUND_STATUS,
	SCORE_ORIGIN_LABEL,
} from "../../copy/round.ts";
import { Link } from "../../router/Router.tsx";
import { PATTERN, poolSubPath, roundPath } from "../../routes.ts";
import {
	ClaimScore,
	DefinitionList,
	Hash,
	RoundScore,
	Section,
	StatusBadge,
	Time,
} from "../../ui/index.ts";

const SAFE_URL = /^https?:\/\//i;

function revisionOutcome(
	detail: ClaimDetail,
	revision: ClaimRevision,
): string | null {
	const resolved = detail.challenges.filter(
		(challenge) =>
			challenge.challengedRevision === revision.revision &&
			challenge.status === "Finalized",
	);
	if (resolved.length === 0) return null;
	return resolved
		.map((challenge) => {
			const how = challenge.source === "Timeout" ? " by timeout" : "";
			const what =
				challenge.outcome === "Debunked" ? "debunked the claim" : "failed";
			return `Challenge ${challenge.challengeId.toString()} ${what}${how}`;
		})
		.join("; ");
}

function RevisionCard({
	detail,
	revision,
}: {
	detail: ClaimDetail;
	revision: ClaimRevision;
}) {
	const { claim } = detail;
	const outcome = revisionOutcome(detail, revision);
	const headingId = useId();
	return (
		<li className="card" aria-labelledby={headingId}>
			<h3 id={headingId}>
				Revision {revision.revision}
				{revision.revision === claim.currentRevision ? " (current)" : ""}
			</h3>
			<DefinitionList
				compact
				items={[
					{
						term: "Published",
						detail: <Time seconds={revision.publishedAt} />,
					},
					{
						term: "Relevance",
						detail: (
							<>
								<ClaimScore
									claim={claim}
									score={revision.adoptedScore}
									revision={revision.revision}
								/>
								{revision.adoptedScoreOrigin ? (
									<span className="meta">
										{" "}
										{SCORE_ORIGIN_LABEL[revision.adoptedScoreOrigin]}.
									</span>
								) : null}
							</>
						),
					},
					{
						term: "Finalized relevance rounds",
						detail: revision.finalizedRoundCount,
					},
					{
						term: "Accuracy record",
						detail: outcome ?? "No resolved challenge against this revision",
					},
					{
						term: "Pinned policies",
						detail: `Claim template v${revision.claimTemplateVersion}, evidence policy v${revision.evidencePolicyVersion}`,
					},
					{
						term: "Manifest",
						detail: (
							<Hash
								value={revision.claimManifestCid}
								label="Manifest content identifier"
							/>
						),
					},
				]}
			/>
		</li>
	);
}

export function VersionHistorySection({ detail }: { detail: ClaimDetail }) {
	const revisions = [...detail.claim.revisions].sort(
		(a, b) => b.revision - a.revision,
	);
	return (
		<Section title="Version history">
			<ol className="card-list" reversed>
				{revisions.map((revision) => (
					<RevisionCard
						key={revision.revision}
						detail={detail}
						revision={revision}
					/>
				))}
			</ol>
		</Section>
	);
}

export function RoundsSection({ detail }: { detail: ClaimDetail }) {
	const { claim } = detail;
	const rounds = [...detail.rounds].sort((a, b) =>
		Number(b.roundId - a.roundId),
	);
	return (
		<Section title="Relevance rounds">
			{rounds.length === 0 ? (
				<p>
					{isArchiveEligible(claim)
						? "No relevance round was held for this claim."
						: "No relevance round has been scheduled for this claim yet."}
				</p>
			) : (
				<ul className="card-list">
					{rounds.map((round) => {
						const status = ROUND_STATUS[round.status];
						return (
							<li key={round.roundId.toString()} className="card">
								<p>
									<Link
										to={roundPath(claim.poolId, claim.claimId, round.roundId)}
									>
										{round.isAppeal
											? `Appeal jury round ${round.roundId}`
											: `Round ${round.roundId}`}
									</Link>{" "}
									for revision {round.revision}{" "}
									<StatusBadge tone={status.tone} label={status.label} />
								</p>
								<p className="meta">
									<RoundScore round={round} label="Issued score" />
									{round.cancelReason
										? ` Cancelled: ${describeCancelReason(round.cancelReason)}.`
										: null}
								</p>
							</li>
						);
					})}
				</ul>
			)}
		</Section>
	);
}

function EvidenceSource({ item }: { item: EvidenceItem }) {
	if (SAFE_URL.test(item.uriOrCid)) {
		return (
			<a href={item.uriOrCid} rel="noopener noreferrer nofollow">
				{item.uriOrCid}
			</a>
		);
	}
	return <Hash value={item.uriOrCid} label="Content identifier" />;
}

function InitialEvidence({ cids }: { cids: readonly string[] }) {
	if (cids.length === 0) {
		return <p>The current revision was published without initial evidence.</p>;
	}
	return (
		<>
			<h3>Published with the current revision</h3>
			<ul className="plain-list">
				{cids.map((cid) => (
					<li key={cid}>
						<Hash value={cid} label="Content identifier" />
					</li>
				))}
			</ul>
		</>
	);
}

export function EvidenceSection({ detail }: { detail: ClaimDetail }) {
	return (
		<Section title="Evidence">
			<InitialEvidence cids={detail.claim.initialEvidenceCids} />
			{detail.evidence.length === 0 ? (
				<p>No evidence item has been submitted since publication.</p>
			) : (
				<ul className="card-list">
					{detail.evidence.map((item) => (
						<li key={item.itemId.toString()} className="card">
							<h3>{item.label ?? `Evidence item ${item.itemId}`}</h3>
							<DefinitionList
								compact
								items={[
									{
										term: "Submitted for",
										detail:
											item.challengeId === null
												? "The claim"
												: `Challenge ${item.challengeId.toString()}`,
									},
									{
										term: "Source class",
										detail: item.sourceClass ?? "Not stated",
									},
									{ term: "Source", detail: <EvidenceSource item={item} /> },
									{
										term: "Content hash",
										detail: (
											<Hash value={item.contentHash} label="Content hash" />
										),
									},
									{
										term: "Source published",
										detail: item.publishedAt ?? "Not stated",
									},
									{
										term: "Retrieved",
										detail: item.retrievedAt ?? "Not stated",
									},
									{
										term: "Submitted",
										detail: <Time seconds={item.submittedAt} />,
									},
								]}
							/>
							{item.authorStatement ? (
								<blockquote>{item.authorStatement}</blockquote>
							) : null}
						</li>
					))}
				</ul>
			)}
		</Section>
	);
}

export function PinnedPoliciesSection({ detail }: { detail: ClaimDetail }) {
	const { claim, pool } = detail;
	return (
		<Section title="Pinned policies">
			<p>
				A pool's policies are fixed when it is created. This claim was published
				under, and is judged against, these versions.
			</p>
			<DefinitionList
				compact
				items={[
					{
						term: "Claim template",
						detail: `Version ${claim.claimTemplateVersion}`,
					},
					{
						term: "Evidence policy",
						detail: `Version ${claim.evidencePolicyVersion}`,
					},
					{
						term: "Relevance policy",
						detail: `Version ${pool.relevancePolicy.version}`,
					},
				]}
			/>
			<p>
				<Link to={poolSubPath(PATTERN.policies, pool.poolId)}>
					Read the pool's policies
				</Link>
			</p>
		</Section>
	);
}
