import { FEED_VIEWS, type Pool } from "@truth-post/sdk";
import { Link, useRouter } from "../router/Router.tsx";
import {
	authorPath,
	FEED_PAGE,
	PAGE_TITLE,
	PATTERN,
	poolPath,
	poolSubPath,
} from "../routes.ts";
import { Notice, StatusBadge } from "../ui/index.ts";

const FEED_TABS = FEED_VIEWS.map((view) => ({
	pattern: PATTERN[FEED_PAGE[view]],
	label: PAGE_TITLE[FEED_PAGE[view]],
}));

export function DeprecatedPoolNotice({ pool }: { pool: Pool }) {
	if (pool.status !== "Deprecated") return null;
	return (
		<Notice tone="caution" title="This pool is deprecated">
			<p>
				Deprecation is a discovery hint from its creator: its claims remain
				readable and challengeable, and new claims can still be posted here.
				{pool.successorPoolId !== null ? (
					<>
						{" "}
						Its successor is{" "}
						<Link to={poolPath(pool.successorPoolId)}>
							pool {pool.successorPoolId.toString()}
						</Link>
						.
					</>
				) : (
					" No successor pool is recorded."
				)}
			</p>
		</Notice>
	);
}

export function PoolHeader({ pool, title }: { pool: Pool; title?: string }) {
	const { location } = useRouter();
	const policiesPath = poolSubPath(PATTERN.policies, pool.poolId);
	return (
		<header className="page-header">
			<p className="kicker">
				Pool {pool.poolId.toString()} · {pool.slug}{" "}
				{pool.status === "Deprecated" ? (
					<StatusBadge tone="caution" label="Deprecated" />
				) : null}
			</p>
			<h1>{title ?? pool.name}</h1>
			<p className="dek">{pool.topicDescription}</p>
			<DeprecatedPoolNotice pool={pool} />
			<nav aria-label="Feed views" className="tabs">
				<ul>
					{FEED_TABS.map((tab) => {
						const to = poolSubPath(tab.pattern, pool.poolId);
						return (
							<li key={tab.pattern}>
								<Link to={to} current={location.pathname === to}>
									{tab.label}
								</Link>
							</li>
						);
					})}
				</ul>
			</nav>
			<p className="cluster meta">
				<Link to={authorPath(pool.poolId)}>Post a claim in this pool</Link>
				<Link to={policiesPath} current={location.pathname === policiesPath}>
					{PAGE_TITLE.policies}
				</Link>
			</p>
		</header>
	);
}
