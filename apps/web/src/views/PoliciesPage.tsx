import type {
	ClaimTemplate,
	EvidencePolicy,
	RelevancePolicy,
} from "@truth-post/content";
import { BPS, formatInteger, type Pool, WAD } from "@truth-post/sdk";
import type { ReactNode } from "react";
import { formatDuration } from "../format/time.ts";
import type { RouteProps } from "../router/Router.tsx";
import { PARAM, parseId } from "../routes.ts";
import { DataSources } from "../shell/DataSources.tsx";
import type { PolicyDocuments, PolicyKind } from "../shell/policyDocument.ts";
import { useShell } from "../shell/ShellContext.tsx";
import { usePolicyDocument } from "../shell/usePolicyDocument.ts";
import { useRead } from "../shell/useRead.ts";
import {
	DefinitionList,
	EthAmount,
	FractionValue,
	Hash,
	Notice,
	Section,
} from "../ui/index.ts";
import { PoolHeader } from "./PoolHeader.tsx";
import { Loading, NotFound, ReadFailure } from "./ReadFailure.tsx";

function List({ items }: { items: readonly string[] }) {
	return (
		<ul>
			{items.map((item) => (
				<li key={item}>{item}</li>
			))}
		</ul>
	);
}

const yes = (value: boolean) => (value ? "Yes" : "No");

function ClaimTemplateDoc({ doc }: { doc: ClaimTemplate }) {
	return (
		<DefinitionList
			items={[
				{
					term: "Required fields",
					detail: <List items={doc.requiredFields} />,
				},
				{
					term: "Field rules",
					detail: (
						<List
							items={Object.entries(doc.fieldValidationRules).map(
								([field, rule]) => `${field}: ${rule.description}`,
							)}
						/>
					),
				},
				{
					term: "Allowed source classes",
					detail: <List items={doc.allowedSourceClasses} />,
				},
				{
					term: "Explicit propositions required",
					detail: yes(
						doc.challengeabilityRequirements.requireExplicitPropositions,
					),
				},
				{
					term: "Timeframe required",
					detail: yes(doc.challengeabilityRequirements.requireTimeframe),
				},
				{
					term: "Falsifiability criteria required",
					detail: yes(
						doc.challengeabilityRequirements.requireFalsifiabilityCriteria,
					),
				},
				{
					term: "Challengeability guidelines",
					detail: <List items={doc.challengeabilityRequirements.guidelines} />,
				},
				{
					term: "Amendments allowed",
					detail: yes(doc.amendmentPolicy.allowAmendments),
				},
				{ term: "Amendment notes", detail: doc.amendmentPolicy.notes },
			]}
		/>
	);
}

function EvidencePolicyDoc({ doc }: { doc: EvidencePolicy }) {
	return (
		<DefinitionList
			items={[
				{
					term: "Admissible source classes",
					detail: <List items={doc.admissibleSourceClasses} />,
				},
				{
					term: "Canonical sources",
					detail: (
						<List
							items={doc.canonicalSources.map(
								(source) =>
									`${source.name} (${source.sourceClass}): ${source.description}`,
							)}
						/>
					),
				},
				{ term: "Tie-break rules", detail: <List items={doc.tieBreakRules} /> },
				{ term: "Insufficient evidence", detail: doc.insufficientEvidenceRule },
				{ term: "Non-falsifiability", detail: doc.nonFalsifiabilityRule },
				{ term: "Freshness", detail: doc.evidenceFreshnessRules.notes },
			]}
		/>
	);
}

function RelevancePolicyDoc({ doc }: { doc: RelevancePolicy }) {
	return (
		<DefinitionList
			items={[
				{ term: "Scoring question", detail: doc.scoringQuestion },
				{
					term: "Scale",
					detail: `${doc.scoreRange.min} to ${doc.scoreRange.max}: ${doc.scoreRange.interpretation}`,
				},
				{
					term: "Rubric",
					detail: (
						<List
							items={doc.scoringRubric.map(
								(band) =>
									`${band.minScore} to ${band.maxScore}, ${band.label}: ${band.description}`,
							)}
						/>
					),
				},
				{ term: "Timeliness", detail: doc.timelinessRule },
				{ term: "Coherence", detail: doc.coherenceRule },
				{ term: "Non-participation", detail: doc.nonParticipationRule },
				{ term: "Pre-reveal leaks", detail: doc.preRevealLeakRule },
			]}
		/>
	);
}

function PolicyDocument<K extends PolicyKind>({
	title,
	kind,
	pool,
	render,
}: {
	title: string;
	kind: K;
	pool: Pool;
	render: (doc: PolicyDocuments[K]) => ReactNode;
}) {
	const policy = pool[kind];
	const doc = usePolicyDocument(pool, kind);
	return (
		<Section title={`${title}, version ${policy.version}`}>
			<p className="meta">
				Content identifier{" "}
				<Hash value={policy.cid} label={`${title} content identifier`} /> · hash{" "}
				<Hash value={policy.contentHash} label={`${title} content hash`} />
			</p>
			<div className="policy-doc">
				{doc.state === "loading" ? (
					<Loading what={title.toLowerCase()} />
				) : null}
				{doc.state === "unavailable" ? (
					<Notice tone="caution" title={`${title} is unavailable`}>
						<p>
							No gateway returned a document matching the pinned identifier. The
							identifier above is the on-chain commitment.
						</p>
					</Notice>
				) : null}
				{doc.state === "inconsistent" ? (
					<Notice
						tone="caution"
						title={`${title} contradicts the pool's reference`}
					>
						<p>
							It is not shown as this pool's policy. The identifiers above are
							the on-chain commitment.
						</p>
						<ul>
							{doc.problems.map((problem) => (
								<li key={problem}>{problem}</li>
							))}
						</ul>
					</Notice>
				) : null}
				{doc.state === "ok" ? render(doc.value) : null}
			</div>
		</Section>
	);
}

const bps = (value: number) => (
	<FractionValue value={{ numerator: BigInt(value), denominator: BPS }} />
);
const wad = (value: bigint) => (
	<FractionValue value={{ numerator: value, denominator: WAD }} />
);
const seconds = (value: bigint) => formatDuration(value);

function Parameters({ pool }: { pool: Pool }) {
	const { challengeParams: c, relevanceParams: r, reputationParams: p } = pool;
	return (
		<Section title="Parameters">
			<Notice tone="info" title="Not validated economics">
				<p>
					A pool's creator chooses these parameters, and they are fixed when the
					pool is created. Neither they nor the reference profile's defaults
					have been validated by economic analysis or live operation.
				</p>
			</Notice>
			<div className="columns">
				<div>
					<h3>Accuracy challenges</h3>
					<DefinitionList
						compact
						items={[
							{
								term: "Minimum challenge stake",
								detail: <EthAmount wei={c.minChallengeStakeWei} />,
							},
							{
								term: "Challenge tax (fraction of bond)",
								detail: bps(c.challengeTaxBps),
							},
							{
								term: "Author's share of counter-stake",
								detail: bps(c.counterStakeAuthorSplitBps),
							},
							{ term: "Court timeout", detail: seconds(c.ddrTimeoutSeconds) },
							{
								term: "Withdrawal cooldown",
								detail: seconds(pool.withdrawalCooldownSeconds),
							},
							{
								term: "Protocol grace period",
								detail: seconds(pool.protocolGracePeriodSeconds),
							},
						]}
					/>
				</div>
				<div>
					<h3>Relevance rounds</h3>
					<DefinitionList
						compact
						items={[
							{
								term: "Stake per seat",
								detail: `${formatInteger(r.seatSize)} utility-token base units`,
							},
							{
								term: "Target round size",
								detail: `${r.roundTargetSize} seats`,
							},
							{ term: "Round cadence", detail: seconds(r.cadenceSeconds) },
							{ term: "Commit window", detail: seconds(r.commitWindowSeconds) },
							{ term: "Reveal window", detail: seconds(r.revealWindowSeconds) },
							{ term: "Proof window", detail: seconds(r.proofWindowSeconds) },
							{ term: "Coherence constant", detail: wad(r.coherenceKWad) },
							{ term: "Dispersion floor", detail: wad(r.epsilonSigmaWad) },
							{
								term: "Fee per seat",
								detail: <EthAmount wei={r.ethFeePerSeatWei} />,
							},
							{
								term: "Round reward floor",
								detail: <EthAmount wei={pool.roundRewardFloorWei} />,
							},
							{
								term: "Appeal admission window",
								detail: seconds(r.appealAdmissionSeconds),
							},
							{
								term: "Appeal funding window",
								detail: seconds(r.appealFundingSeconds),
							},
							{
								term: "Appeal contribution multiplier",
								detail: wad(r.appealContributionMultiplierWad),
							},
						]}
					/>
				</div>
				<div>
					<h3>Author reputation</h3>
					<DefinitionList
						compact
						items={[
							{
								term: "Decay per epoch",
								detail: bps(p.authorReputationDecayBpsPerEpoch),
							},
							{
								term: "Epoch length",
								detail: seconds(p.authorReputationDecayEpochSeconds),
							},
							{
								term: "Slash when debunked",
								detail: bps(p.authorBustSlashBps),
							},
						]}
					/>
				</div>
			</div>
		</Section>
	);
}

export function PoliciesPage({ params }: RouteProps) {
	const { config } = useShell();
	const poolId = parseId(params[PARAM.pool]);
	const record = useRead(
		(source) =>
			poolId === null
				? Promise.resolve(null)
				: source.getPool(poolId, config.deploymentId),
		[poolId, config.deploymentId],
	);
	if (record.state === "loading") return <Loading what="policies" />;
	if (record.state === "error")
		return <ReadFailure error={record.error} what="The pool" />;
	if (record.data === null)
		return <NotFound what="Pool" provenance={record.provenance} />;
	const { pool } = record.data;
	return (
		<>
			<PoolHeader pool={pool} title={`${pool.name}: policies`} />
			<DataSources answer={record} />
			<PolicyDocument
				title="Claim template"
				pool={pool}
				kind="claimTemplate"
				render={(doc) => <ClaimTemplateDoc doc={doc} />}
			/>
			<PolicyDocument
				title="Evidence policy"
				pool={pool}
				kind="evidencePolicy"
				render={(doc) => <EvidencePolicyDoc doc={doc} />}
			/>
			<PolicyDocument
				title="Relevance policy"
				pool={pool}
				kind="relevancePolicy"
				render={(doc) => <RelevancePolicyDoc doc={doc} />}
			/>
			<Parameters pool={pool} />
		</>
	);
}
