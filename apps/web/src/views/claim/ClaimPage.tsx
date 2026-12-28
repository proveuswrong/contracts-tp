import { ArticleBodySchema, type ClaimManifest } from "@truth-post/content";
import type { ClaimDetail } from "@truth-post/sdk";
import { useId } from "react";
import { claimStatus, earlierRevisionRecord } from "../../copy/status.ts";
import { Link, type RouteProps } from "../../router/Router.tsx";
import { PARAM, parseId, poolPath } from "../../routes.ts";
import { Slot } from "../../shell/actionMount.tsx";
import { DataSources, GatewayNote } from "../../shell/DataSources.tsx";
import { useShell } from "../../shell/ShellContext.tsx";
import { type ContentState, useContent } from "../../shell/useContent.ts";
import { useRead } from "../../shell/useRead.ts";
import { Article, Hash, Notice, Section, StatusBadge } from "../../ui/index.ts";
import { fallbackHeadline, useClaimManifest } from "../ClaimHeadline.tsx";
import { DeprecatedPoolNotice } from "../PoolHeader.tsx";
import { Loading, NotFound, ReadFailure } from "../ReadFailure.tsx";
import { ChallengesSection } from "./ChallengesSection.tsx";
import {
	EvidenceSection,
	PinnedPoliciesSection,
	RoundsSection,
	VersionHistorySection,
} from "./RecordSections.tsx";
import { BondSection, ScoresSection } from "./ScoresSection.tsx";

function ContentUnavailable({
	state,
	what,
}: {
	state: Extract<ContentState<unknown>, { state: "unavailable" }>;
	what: string;
}) {
	const { gatewayLabel } = useShell();
	return (
		<Notice tone="caution" title={`${what} is unavailable`}>
			<p>
				It could not be fetched and verified against its on-chain identifier.
				The chain record on this page is complete and unaffected.
			</p>
			{state.attempts.length > 0 ? (
				<ul>
					{state.attempts.map((attempt) => (
						<li key={attempt.url}>
							{gatewayLabel(attempt.gatewayId)}:{" "}
							{attempt.error ?? "no verified response"}
						</li>
					))}
				</ul>
			) : (
				<p>{state.reason}</p>
			)}
		</Notice>
	);
}

function Propositions({ manifest }: { manifest: ClaimManifest }) {
	return (
		<Section title="Propositions">
			<p className="meta">Timeframe: {manifest.timeframe.description}</p>
			<ol className="propositions">
				{manifest.propositions.map((proposition) => (
					<li key={proposition.id}>
						<p>{proposition.statement}</p>
						{proposition.falsifiabilityCriteria ? (
							<p className="meta">
								Would be false if: {proposition.falsifiabilityCriteria}
							</p>
						) : null}
					</li>
				))}
			</ol>
		</Section>
	);
}

function ArticleSection({ cid }: { cid: string }) {
	const body = useContent(cid, ArticleBodySchema);
	const { gatewayLabel } = useShell();
	if (body.state === "loading") return <Loading what="article" />;
	if (body.state === "unavailable")
		return <ContentUnavailable state={body} what="The article body" />;
	return (
		<Section title="Article">
			<Article body={body.value.body} format={body.value.format} />
			{body.value.citations && body.value.citations.length > 0 ? (
				<>
					<h3>Citations</h3>
					<ol>
						{body.value.citations.map((citation) => (
							<li key={citation.label}>{citation.label}</li>
						))}
					</ol>
				</>
			) : null}
			<GatewayNote attempts={body.attempts} gatewayLabel={gatewayLabel} />
		</Section>
	);
}

function ClaimArticle({ detail }: { detail: ClaimDetail }) {
	const { claim, pool } = detail;
	const manifest = useClaimManifest(claim);
	const { gatewayLabel } = useShell();
	const status = claimStatus(claim);
	const earlier = earlierRevisionRecord(claim);
	const headline =
		manifest.state === "ok" ? manifest.value.headline : fallbackHeadline(claim);
	const headlineId = useId();
	return (
		<article aria-labelledby={headlineId}>
			<header className="page-header">
				<p className="kicker">
					<Link to={poolPath(pool.poolId)}>{pool.name}</Link> · Claim{" "}
					{claim.claimId.toString()} · Revision {claim.currentRevision}
				</p>
				<h1 id={headlineId}>{headline}</h1>
				{manifest.state === "ok" ? (
					<p className="dek">{manifest.value.summary}</p>
				) : null}
				<p>
					<StatusBadge tone={status.tone} label={status.label} />
				</p>
				<p className="meta">{status.explanation}</p>
				{earlier ? <p className="meta">{earlier}</p> : null}
				<DeprecatedPoolNotice pool={pool} />
			</header>
			{manifest.state === "unavailable" ? (
				<ContentUnavailable state={manifest} what="The claim text" />
			) : null}
			{manifest.state === "ok" ? (
				<>
					<GatewayNote
						attempts={manifest.attempts}
						gatewayLabel={gatewayLabel}
					/>
					{manifest.value.articleBodyCid === claim.articleBodyCid ? null : (
						<Notice tone="caution" title="The claim text names another body">
							<p>
								The claim text points to article body{" "}
								<Hash
									value={manifest.value.articleBodyCid}
									label="Article body named by the claim text"
								/>
								, but the chain record for this revision points to{" "}
								<Hash
									value={claim.articleBodyCid}
									label="Article body on the chain record"
								/>
								. The article below is the one on the chain record.
							</p>
						</Notice>
					)}
					<Propositions manifest={manifest.value} />
				</>
			) : null}
			<ArticleSection cid={claim.articleBodyCid} />
			<ScoresSection detail={detail} />
			<BondSection detail={detail} />
			<ChallengesSection detail={detail} />
			<RoundsSection detail={detail} />
			<VersionHistorySection detail={detail} />
			<EvidenceSection detail={detail} />
			<PinnedPoliciesSection detail={detail} />
			<Slot name="claim.actions" props={{ detail }} />
		</article>
	);
}

export function ClaimPage({ params }: RouteProps) {
	const { config } = useShell();
	const poolId = parseId(params[PARAM.pool]);
	const claimId = parseId(params[PARAM.claim]);
	const detail = useRead(
		(source) =>
			poolId === null || claimId === null
				? Promise.resolve(null)
				: source.getClaim(poolId, claimId, config.deploymentId),
		[poolId, claimId, config.deploymentId],
	);
	if (detail.state === "loading") return <Loading what="claim" />;
	if (detail.state === "error")
		return <ReadFailure error={detail.error} what="The claim" />;
	if (detail.data === null)
		return <NotFound what="Claim" provenance={detail.provenance} />;
	return (
		<div aria-busy={detail.refreshing}>
			<DataSources answer={detail} asOfBlock={detail.data.currentBlock} />
			<ClaimArticle detail={detail.data} />
		</div>
	);
}
