import { RevisionHistorySchema } from "@truth-post/content";
import {
	type Claim,
	type Pool,
	prepareCreateClaim,
	prepareFinalizeAmendment,
	publishedClaimId,
} from "@truth-post/sdk";
import { claimPath, PATTERN, poolPath, poolSubPath } from "../routes.ts";
import { Link, useShell } from "../shell/index.ts";
import { usePolicyDocument } from "../shell/usePolicyDocument.ts";
import { EthAmount, Notice, Section } from "../ui/index.ts";
import { ether } from "./amounts.ts";
import { stagePublication } from "./documents.ts";
import {
	attachments,
	EvidenceFields,
	Input,
	PoolPicker,
	Repeater,
	Text,
} from "./Fields.tsx";
import { fieldNames, positive, value } from "./input.ts";
import { Action } from "./Transaction.tsx";

const formNames = fieldNames(
	"headline",
	"summary",
	"body",
	"language",
	"geography",
	"timeframe",
	"statement",
	"criteria",
	"bond",
);

export function AuthorPage({ query }: { query: URLSearchParams }) {
	return (
		<div className="stack">
			<h1>Post a claim</h1>
			<p>
				Put a bond behind a public, testable claim. No editor approves it.
				Anyone can challenge any proposition under this pool’s rules.
			</p>
			<PoolPicker query={query}>
				{(pool) => <Publication pool={pool} />}
			</PoolPicker>
		</div>
	);
}

export const debunkingTerms =
	"Debunking one proposition closes the whole claim. The challenger receives the bond pinned at challenge opening and the author loses reputation in this pool.";
export const timeoutTerms =
	"A timeout is procedural, not a decision on the merits. It debunks by forfeiture only if the challenger alone paid their share. Otherwise the challenge fails and the author earns no reputation reward.";

export function BondRisk({ amount }: { amount?: bigint }) {
	return (
		<p>
			Your full bond
			{amount !== undefined ? (
				<>
					{" "}
					of <EthAmount wei={amount} />
				</>
			) : null}{" "}
			stays locked until withdrawal completes, a decrease returns part of it, or
			the claim closes. {debunkingTerms} {timeoutTerms}
		</p>
	);
}

export function RevisionRisk() {
	return (
		<p>
			While editing, the last published revision remains challengeable.
			Finalizing resets confidence to zero and starts a revision with no
			relevance score until its own assessment. The old revision, its
			adjudication history and any pending relevance appeal remain intact.
		</p>
	);
}

function draft(data: FormData) {
	const criteria = data.getAll(formNames.criteria);
	const geography = value(data, formNames.geography);
	return {
		headline: value(data, formNames.headline),
		summary: value(data, formNames.summary),
		body: value(data, formNames.body),
		timeframe: { description: value(data, formNames.timeframe) },
		language: value(data, formNames.language),
		...(geography ? { geography } : {}),
		publishedAt: new Date().toISOString(),
		propositions: data.getAll(formNames.statement).map((text, index) => {
			const falsifiabilityCriteria = String(criteria[index] ?? "").trim();
			return {
				id: `p${index + 1}`,
				statement: String(text).trim(),
				...(falsifiabilityCriteria ? { falsifiabilityCriteria } : {}),
			};
		}),
	};
}

export function Publication({ pool, claim }: { pool: Pool; claim?: Claim }) {
	const { content } = useShell();
	const template = usePolicyDocument(pool, "claimTemplate");
	const evidence = usePolicyDocument(pool, "evidencePolicy");
	const problems = [template, evidence].flatMap((state) =>
		state.state === "inconsistent" ? state.problems : [],
	);
	if (problems.length)
		return (
			<Notice tone="negative" title="Pool rules inconsistent">
				{problems.join(" ")} This form cannot check a submission against
				unverified rules.{" "}
				<Link to={poolSubPath(PATTERN.policies, pool.poolId)}>
					Inspect the recorded policies
				</Link>
			</Notice>
		);
	if (template.state === "unavailable" || evidence.state === "unavailable")
		return (
			<Notice tone="negative" title="Pool rules unavailable">
				The pinned template and evidence policy are needed to check this
				submission. Retry after the gateways recover.
			</Notice>
		);
	if (template.state !== "ok" || evidence.state !== "ok")
		return <p role="status">Reading the pool’s pinned rules…</p>;
	const rules = template.value;
	const policy = evidence.value;
	const source =
		rules.allowedSourceClasses.find((item) =>
			policy.admissibleSourceClasses.includes(item),
		) ?? rules.allowedSourceClasses[0];
	return (
		<div className="stack">
			{pool.status === "Deprecated" && (
				<Notice tone="caution" title="Deprecated pool">
					The creator has marked this pool as deprecated. Check the successor
					before posting.
				</Notice>
			)}
			<p>
				<Link to={poolSubPath(PATTERN.policies, pool.poolId)}>
					Read {pool.name} policies
				</Link>{" "}
				· Template v{pool.claimTemplate.version} · Evidence policy v
				{pool.evidencePolicy.version}
			</p>
			{claim && (
				<>
					<Notice title="Pending edit" tone="caution">
						Submit a complete replacement, including evidence.{" "}
						{rules.amendmentPolicy.notes}
					</Notice>
					<RevisionRisk />
				</>
			)}
			<Action
				claim={claim}
				label={claim ? "Finalize amendment" : "Post claim"}
				primary
				build={async ({ deployment, data }) => {
					const amount = claim
						? claim.authorBondWei
						: positive(ether(value(data, formNames.bond)));
					const previous = claim
						? {
								history: (
									await content.fetchJson(
										claim.revisionHistoryCid,
										RevisionHistorySchema,
									)
								).value,
								manifestCid: claim.claimManifestCid,
								revision: claim.currentRevision,
								outcome: claim.adjudicationOutcome,
							}
						: undefined;
					const notes = await attachments(data, claim?.claimId);
					const staged = await stagePublication(
						{ pool, template: rules, evidencePolicy: policy },
						draft(data),
						notes,
						previous,
					);
					const { manifest, warnings, revision } = staged;
					return {
						call: claim
							? prepareFinalizeAmendment({
									deployment,
									claimId: claim.claimId,
									content: revision,
								})
							: prepareCreateClaim({
									deployment,
									poolId: pool.poolId,
									content: revision,
									value: amount,
								}),
						documents: staged.documents,
						review: (
							<>
								<p>
									{pool.name} · Revision {manifest.revision} · {notes.length}{" "}
									evidence item(s)
								</p>
								<strong>{manifest.headline}</strong>
								<p>{manifest.summary}</p>
								<ol>
									{manifest.propositions.map((p) => (
										<li key={p.id}>{p.statement}</li>
									))}
								</ol>
								{warnings.length > 0 && (
									<Notice
										title="Warnings, not editorial approval"
										tone="caution"
									>
										<p>{warnings.map((f) => f.message).join(" · ")}</p>These do
										not prevent publication.
									</Notice>
								)}
								<BondRisk amount={amount} />
								{claim && <RevisionRisk />}
							</>
						),
						result: (receipt) => {
							const claimId = publishedClaimId(deployment, receipt);
							return (
								<p>
									Revision {manifest.revision} of “{manifest.headline}” is
									public.{" "}
									{claimId !== undefined && (
										<>
											<Link to={claimPath(pool.poolId, claimId)}>
												View claim #{String(claimId)}
											</Link>
											.{" "}
										</>
									)}
									Look for it under{" "}
									<Link to={poolSubPath(PATTERN.pending, pool.poolId)}>
										awaiting relevance
									</Link>{" "}
									in <Link to={poolPath(pool.poolId)}>{pool.name}</Link>.
								</p>
							);
						},
					};
				}}
			>
				<Section title="Report">
					<Input
						label="Headline"
						name={formNames.headline}
						hint={rules.fieldValidationRules.headline?.description}
					/>
					<Text
						label="Summary"
						name={formNames.summary}
						hint={rules.fieldValidationRules.summary?.description}
					/>
					<Text
						label="Article body"
						name={formNames.body}
						rows={9}
						hint="Write in Markdown. Keep sensitive information out of the public record."
					/>
					<Input
						label="Language"
						name={formNames.language}
						defaultValue="en"
						hint={rules.fieldValidationRules.language?.description}
					/>
					<Input
						label="Geography"
						name={formNames.geography}
						required={false}
						hint="Optional"
					/>
					<Input
						label="Timeframe"
						name={formNames.timeframe}
						hint="When should the statements below be evaluated?"
					/>
				</Section>
				<p>{rules.challengeabilityRequirements.guidelines.join(" ")}</p>
				<Repeater title="Testable propositions" add="Add proposition">
					{(i) => (
						<div key={`proposition-${i}`}>
							<Text label={`Proposition ${i + 1}`} name={formNames.statement} />
							<Input
								label={`Falsifiability criteria ${i + 1}`}
								name={formNames.criteria}
								required={false}
								hint="What evidence would disprove this?"
							/>
						</div>
					)}
				</Repeater>
				<p>
					Admissible source classes: {policy.admissibleSourceClasses.join(", ")}
					.
				</p>
				<Repeater title="Initial evidence" add="Add evidence">
					{(i) => (
						<EvidenceFields
							key={`evidence-${i}`}
							index={i}
							sourceClass={source}
						/>
					)}
				</Repeater>
				<Section title="Author bond">
					{!claim && (
						<Input
							label="Author bond (ETH)"
							inputMode="decimal"
							name={formNames.bond}
							hint="Any positive amount, down to one wei. A small bond builds confidence slowly."
						/>
					)}
					<BondRisk {...(claim ? { amount: claim.authorBondWei } : {})} />
				</Section>
			</Action>
		</div>
	);
}
