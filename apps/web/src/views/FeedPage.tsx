import {
	FEED_ORDER_LABELS,
	FEED_ORDERS,
	type FeedItem,
	type FeedOrder,
	type FeedView,
	isMainFeedEligible,
} from "@truth-post/sdk";
import { useId } from "react";
import { CONFIDENCE_SCORE } from "../copy/score.ts";
import { claimStatus } from "../copy/status.ts";
import { Link, type RouteProps, useRouter } from "../router/Router.tsx";
import {
	claimPath,
	FEED_PAGE,
	ORDER_PARAM,
	PAGE_TITLE,
	PARAM,
	parseId,
} from "../routes.ts";
import { Slot } from "../shell/actionMount.tsx";
import { DataSources } from "../shell/DataSources.tsx";
import { useShell } from "../shell/ShellContext.tsx";
import { INDEXER_ONLY, useRead } from "../shell/useRead.ts";
import { classes } from "../ui/classes.ts";
import {
	ClaimScore,
	ConfidenceValue,
	EthAmount,
	FractionValue,
	StatusBadge,
} from "../ui/index.ts";
import { fallbackHeadline, useClaimManifest } from "./ClaimHeadline.tsx";
import { PoolHeader } from "./PoolHeader.tsx";
import { Loading, NotFound, ReadFailure } from "./ReadFailure.tsx";

type FeedSpec = {
	dek: string;
	ordered: boolean;
	empty: string;
};

const FEED_SPECS: Readonly<Record<FeedView, FeedSpec>> = {
	main: {
		dek: "Live claims whose current revision has an adopted relevance score, with no unresolved challenge.",
		ordered: true,
		empty: "No claim is eligible for the main feed yet.",
	},
	dispute: {
		dek: "Claims with an unresolved accuracy challenge, whether before the external court or in a queued challenge's cancellation window. Being challenged is not a finding against a claim.",
		ordered: false,
		empty: "No claim in this pool is under dispute.",
	},
	archive: {
		dek: "Closed, debunked and withdrawn claims, kept as historical records.",
		ordered: false,
		empty: "The archive is empty.",
	},
	pending: {
		dek: "Live claims whose current revision has no adopted relevance score yet, and claims with a pending edit or withdrawal. No relevance score is shown here.",
		ordered: false,
		empty:
			"No claim in this pool is awaiting relevance or a pending edit or withdrawal.",
	},
};

function orderFromQuery(query: URLSearchParams): FeedOrder | undefined {
	const requested = query.get(ORDER_PARAM);
	return FEED_ORDERS.find((order) => order === requested);
}

function OrderSwitch({ order }: { order: FeedOrder }) {
	const { location, navigate } = useRouter();
	const name = useId();
	const choose = (next: FeedOrder) =>
		navigate(
			`${location.pathname}?${new URLSearchParams({ [ORDER_PARAM]: next })}`,
			{ replace: true },
		);
	return (
		<fieldset className="segmented">
			<legend>Order</legend>
			{FEED_ORDERS.map((option) => (
				<label key={option}>
					<input
						type="radio"
						name={name}
						checked={option === order}
						onChange={() => choose(option)}
					/>
					<span>{FEED_ORDER_LABELS[option]}</span>
				</label>
			))}
		</fieldset>
	);
}

function FeedEntry({
	item,
	rank,
	showScore,
}: {
	item: FeedItem;
	rank: number | null;
	showScore: boolean;
}) {
	const manifest = useClaimManifest(item.claim);
	const status = claimStatus(item.claim);
	const headline =
		manifest.state === "ok"
			? manifest.value.headline
			: fallbackHeadline(item.claim);
	const percentile = isMainFeedEligible(item.claim)
		? item.confidencePercentile
		: null;
	const headingId = `claim-${item.claim.claimId}`;
	return (
		<li
			className={classes("feed-item", rank === null && "feed-item--unranked")}
		>
			{rank !== null ? (
				<p className="feed-item__rank" aria-hidden="true">
					{rank}
				</p>
			) : null}
			<article aria-labelledby={headingId}>
				<h3 className="feed-item__headline" id={headingId}>
					<Link
						className="feed-item__link"
						to={claimPath(item.claim.poolId, item.claim.claimId)}
					>
						{headline}
					</Link>
				</h3>
				{manifest.state === "ok" ? (
					<p className="feed-item__summary">{manifest.value.summary}</p>
				) : null}
				{manifest.state === "unavailable" ? (
					<p className="meta">
						The claim text is unavailable on every gateway; the chain record is
						linked.
					</p>
				) : null}
				<p className="meta cluster">
					<StatusBadge
						tone={status.tone}
						label={status.label}
						detail={status.explanation}
					/>
					{showScore ? (
						<ClaimScore claim={item.claim} score={item.relevanceScore} />
					) : null}
					<span>
						Bond <EthAmount wei={item.claim.authorBondWei} />
					</span>
					<span>
						{CONFIDENCE_SCORE} <ConfidenceValue integral={item.rawConfidence} />
						{percentile ? (
							<>
								{" "}
								(percentile <FractionValue value={percentile} />)
							</>
						) : null}
					</span>
					<span>Revision {item.claim.currentRevision}</span>
				</p>
			</article>
		</li>
	);
}

function FeedBody({
	poolId,
	view,
	order,
}: {
	poolId: bigint;
	view: FeedView;
	order: FeedOrder | undefined;
}) {
	const { config } = useShell();
	const spec = FEED_SPECS[view];
	const feed = useRead(
		(source) =>
			source.getFeed(
				poolId,
				view,
				spec.ordered ? order : undefined,
				config.deploymentId,
			),
		[poolId, view, order ?? null, config.deploymentId],
		INDEXER_ONLY,
	);
	if (feed.state === "loading")
		return <Loading what={PAGE_TITLE[FEED_PAGE[view]]} />;
	if (feed.state === "error")
		return (
			<ReadFailure error={feed.error} what={PAGE_TITLE[FEED_PAGE[view]]} />
		);
	const { items, orderLabel } = feed.data;
	return (
		<div aria-busy={feed.refreshing}>
			{spec.ordered ? <OrderSwitch order={feed.data.order} /> : null}
			<DataSources answer={feed} asOfBlock={feed.data.asOfBlock} />
			<p className="meta">
				{items.length} {items.length === 1 ? "claim" : "claims"}
				{spec.ordered ? `, ordered by ${orderLabel.toLowerCase()}` : null}.
			</p>
			{items.length === 0 ? (
				<p>{spec.empty}</p>
			) : (
				<ol className="feed" aria-label={PAGE_TITLE[FEED_PAGE[view]]}>
					{items.map((item, index) => (
						<FeedEntry
							key={item.claim.claimId.toString()}
							item={item}
							rank={spec.ordered ? index + 1 : null}
							showScore={view !== "pending"}
						/>
					))}
				</ol>
			)}
		</div>
	);
}

export function FeedPage({
	view,
	params,
	query,
}: RouteProps & { view: FeedView }) {
	const { config } = useShell();
	const poolId = parseId(params[PARAM.pool]);
	const spec = FEED_SPECS[view];
	const titleId = useId();
	const pool = useRead(
		(source) =>
			poolId === null
				? Promise.resolve(null)
				: source.getPool(poolId, config.deploymentId),
		[poolId, config.deploymentId],
	);
	if (poolId === null) return <NotFound what="Pool" />;
	if (pool.state === "loading") return <Loading what="pool" />;
	if (pool.state === "error")
		return <ReadFailure error={pool.error} what="The pool" />;
	if (pool.data === null)
		return <NotFound what="Pool" provenance={pool.provenance} />;
	const order = orderFromQuery(query);
	return (
		<>
			<PoolHeader pool={pool.data.pool} />
			<Slot name="pool.actions" props={{ pool: pool.data.pool }} />
			<section aria-labelledby={titleId} className="section">
				<header className="section__header">
					<h2 id={titleId} className="section__title">
						{PAGE_TITLE[FEED_PAGE[view]]}
					</h2>
				</header>
				<p className="dek">{spec.dek}</p>
				<FeedBody poolId={poolId} view={view} order={order} />
			</section>
		</>
	);
}
