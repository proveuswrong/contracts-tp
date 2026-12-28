import type { GatewayHealthReport } from "@truth-post/content";
import type { IndexerHealth } from "@truth-post/sdk";
import { formatInteger } from "@truth-post/sdk";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { formatDuration, formatIsoTimestamp } from "../format/time.ts";
import type { RouteProps } from "../router/Router.tsx";
import { PARAM, parseId } from "../routes.ts";
import { Slot } from "../shell/actionMount.tsx";
import { DataSources } from "../shell/DataSources.tsx";
import { useShell } from "../shell/ShellContext.tsx";
import { INDEXER_ONLY, useRead } from "../shell/useRead.ts";
import {
	Button,
	DefinitionList,
	EthAmount,
	Hash,
	Section,
	StatusBadge,
	Time,
	type Tone,
} from "../ui/index.ts";
import { PoolHeader } from "./PoolHeader.tsx";
import { Loading, NotFound, ReadFailure } from "./ReadFailure.tsx";

type Probe<T> =
	| { state: "loading" }
	| { state: "ok"; value: T }
	| { state: "error"; reason: string };

function useProbe<T>(probe: () => Promise<T>): Probe<T> {
	const [result, setResult] = useState<Probe<T>>({ state: "loading" });
	useEffect(() => {
		let cancelled = false;
		probe().then(
			(value) => !cancelled && setResult({ state: "ok", value }),
			(error: unknown) =>
				!cancelled && setResult({ state: "error", reason: reasonOf(error) }),
		);
		return () => {
			cancelled = true;
		};
	}, [probe]);
	return result;
}

const SERVICE_STATE = {
	answering: { tone: "neutral", label: "Answering" },
	unhealthy: { tone: "negative", label: "Unhealthy" },
	unreachable: { tone: "negative", label: "Unreachable" },
} as const satisfies Record<string, { tone: Tone; label: string }>;

function ServiceBadge({ state }: { state: keyof typeof SERVICE_STATE }) {
	return <StatusBadge {...SERVICE_STATE[state]} />;
}

const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

function IndexerRow({
	label,
	probe,
}: {
	label: string;
	probe: Probe<IndexerHealth>;
}) {
	if (probe.state === "loading")
		return (
			<tr>
				<th scope="row">{label}</th>
				<td colSpan={INDEXER_COLUMNS.data.length}>Checking…</td>
			</tr>
		);
	if (probe.state === "error") {
		return (
			<tr>
				<th scope="row">{label}</th>
				<td>
					<ServiceBadge state="unreachable" />
				</td>
				<td>{probe.reason}</td>
			</tr>
		);
	}
	const health = probe.value;
	return (
		<tr>
			<th scope="row">{label}</th>
			<td>
				<ServiceBadge state={health.healthy ? "answering" : "unhealthy"} />
			</td>
			<td>
				<div>
					Block {formatInteger(health.headBlock)} of{" "}
					{formatInteger(health.chainHeadBlock)}
					{health.lagBlocks > 0n
						? ` (${formatInteger(health.lagBlocks)} behind)`
						: " (in sync)"}
				</div>
				{health.lastError ? <div>{health.lastError}</div> : null}
				{health.lastSyncedAt ? (
					<div>Last synced {formatIsoTimestamp(health.lastSyncedAt)}</div>
				) : null}
			</td>
		</tr>
	);
}

type Columns = { rowHeader: string; data: readonly string[] };

const INDEXER_COLUMNS: Columns = {
	rowHeader: "Indexer",
	data: ["State", "Block freshness and detail"],
};
const GATEWAY_COLUMNS: Columns = {
	rowHeader: "Gateway",
	data: ["State", "Detail"],
};

function HealthTable({
	caption,
	columns,
	children,
}: {
	caption: string;
	columns: Columns;
	children: ReactNode;
}) {
	return (
		<div className="table-wrap">
			<table>
				<caption>{caption}</caption>
				<thead>
					<tr>
						{[columns.rowHeader, ...columns.data].map((column) => (
							<th key={column} scope="col">
								{column}
							</th>
						))}
					</tr>
				</thead>
				<tbody>{children}</tbody>
			</table>
		</div>
	);
}

function IndexerTable() {
	const { sources: all, refreshed } = useShell();
	const sources = useMemo(
		() => all.filter((handle) => handle.kind === "indexer"),
		[all],
	);
	const probe = useCallback(
		() =>
			refreshed(() =>
				Promise.allSettled(sources.map((handle) => handle.source.getHealth())),
			),
		[sources, refreshed],
	);
	const probes = useProbe(probe);
	return (
		<HealthTable
			caption="Indexers, in failover order"
			columns={INDEXER_COLUMNS}
		>
			{sources.map((handle, index) => {
				const settled = probes.state === "ok" ? probes.value[index] : undefined;
				const probe: Probe<IndexerHealth> = !settled
					? { state: "loading" }
					: settled.status === "fulfilled"
						? { state: "ok", value: settled.value }
						: { state: "error", reason: reasonOf(settled.reason) };
				return (
					<IndexerRow key={handle.id} label={handle.label} probe={probe} />
				);
			})}
		</HealthTable>
	);
}

function GatewayTable() {
	const { content, gatewayLabel, refreshed } = useShell();
	const probe = useCallback(
		() => refreshed(() => content.checkHealth()),
		[content, refreshed],
	);
	const reports = useProbe<GatewayHealthReport[]>(probe);
	return (
		<HealthTable
			caption="Content gateways, in preference order"
			columns={GATEWAY_COLUMNS}
		>
			{reports.state === "loading" ? (
				<tr>
					<th scope="row">All gateways</th>
					<td colSpan={GATEWAY_COLUMNS.data.length}>Checking…</td>
				</tr>
			) : reports.state === "error" ? (
				<tr>
					<th scope="row">All gateways</th>
					<td colSpan={GATEWAY_COLUMNS.data.length}>{reports.reason}</td>
				</tr>
			) : (
				reports.value.map((report) => (
					<tr key={report.gatewayId}>
						<th scope="row">{gatewayLabel(report.gatewayId)}</th>
						<td>
							<ServiceBadge
								state={report.healthy ? "answering" : "unreachable"}
							/>
						</td>
						<td>
							{report.error ??
								`${report.latencyMs} ms${report.pinCount !== undefined ? `, ${report.pinCount} pinned documents` : ""}`}
						</td>
					</tr>
				))
			)}
		</HealthTable>
	);
}

function ServiceHealth() {
	const { refresh } = useShell();
	return (
		<Section
			title="Read services"
			aside={<Button onClick={refresh}>Check again</Button>}
		>
			<IndexerTable />
			<GatewayTable />
		</Section>
	);
}

export function PoolHealthPage({ params }: RouteProps) {
	const { config } = useShell();
	const poolId = parseId(params[PARAM.pool]);
	const record = useRead(
		(source) =>
			poolId === null
				? Promise.resolve(null)
				: source.getPool(poolId, config.deploymentId),
		[poolId, config.deploymentId],
	);
	const health = useRead(
		(source) =>
			poolId === null
				? Promise.resolve(null)
				: source.getPoolHealth(poolId, config.deploymentId),
		[poolId, config.deploymentId],
		INDEXER_ONLY,
	);
	if (record.state === "loading") return <Loading what="pool" />;
	if (record.state === "error")
		return <ReadFailure error={record.error} what="The pool" />;
	if (record.data === null)
		return <NotFound what="Pool" provenance={record.provenance} />;
	const { pool } = record.data;
	return (
		<>
			<PoolHeader pool={pool} title={`${pool.name}: health`} />
			<Slot name="pool.curator" props={{ pool }} />
			<Section title="Service budget and curators">
				{health.state === "loading" ? <Loading what="pool health" /> : null}
				{health.state === "error" ? (
					<ReadFailure error={health.error} what="Pool health" />
				) : null}
				{health.state === "ok" && health.data === null ? (
					<NotFound what="Pool health" provenance={health.provenance} />
				) : null}
				{health.state === "ok" && health.data !== null ? (
					<>
						<DataSources answer={health} />
						{health.data.budget.pausedForInsufficientFunds ? (
							<p>
								<StatusBadge
									tone="caution"
									label="Paused for insufficient funds"
								/>{" "}
								New ordinary relevance rounds wait until the unencumbered
								service budget covers a round's fees. Contested appeals are not
								paused and can still proceed.
							</p>
						) : null}
						<DefinitionList
							items={[
								{
									term: "Service budget",
									detail: <EthAmount wei={health.data.budget.balanceWei} />,
								},
								{
									term: "Reserved for open rounds",
									detail: <EthAmount wei={health.data.budget.reservedWei} />,
								},
								{
									term: "Unencumbered",
									detail: (
										<EthAmount wei={health.data.budget.unencumberedWei} />
									),
								},
								{
									term: "Active curators",
									detail: health.data.activeCuratorCount,
								},
								{
									term: "Eligible seats",
									detail: health.data.eligibleSeatCount.toString(),
								},
								{
									term: "Round cadence",
									detail: formatDuration(health.data.roundCadenceSeconds),
								},
								{
									term: "Rounds in progress",
									detail: health.data.activeRoundCount,
								},
								{
									term: "Last round finalized",
									detail:
										health.data.lastRoundFinalizedAt !== null ? (
											<Time seconds={health.data.lastRoundFinalizedAt} />
										) : (
											"None yet"
										),
								},
								{
									term: "Indexer block freshness",
									detail: `Block ${formatInteger(health.data.indexerHeadBlock)} of ${formatInteger(health.data.chainHeadBlock)}`,
								},
							]}
						/>
					</>
				) : null}
			</Section>
			<ServiceHealth />
		</>
	);
}

export function StatusPage() {
	const { config } = useShell();
	const adapters = config.developmentAdapters;
	return (
		<>
			<header className="page-header">
				<p className="kicker">System status</p>
				<h1>Deployment and read services</h1>
			</header>
			<Section title="Deployment">
				<DefinitionList
					items={[
						{ term: "Label", detail: config.label ?? "Unnamed deployment" },
						{
							term: "Deployment identifier",
							detail: <Hash value={config.deploymentId} full />,
						},
						{
							term: "Profile",
							detail:
								config.profile === "development" ? "Development" : "Reference",
						},
						{ term: "Chain", detail: config.chainId },
						{
							term: "Deployed at block",
							detail: formatInteger(BigInt(config.deploymentBlock)),
						},
						{
							term: "Arbitrator",
							detail: adapters.arbitrator
								? "Development mock: rulings are simulated"
								: "External court",
						},
						{
							term: "Randomness",
							detail: adapters.randomness
								? "Development block-hash randomness: a block producer can bias curator drafts"
								: "External randomness",
						},
						{
							term: "Utility token",
							detail: adapters.utilityToken
								? "Development token"
								: "Deployed token",
						},
						{
							term: "Pool registry",
							detail: <Hash value={config.addresses.poolRegistry} full />,
						},
					]}
				/>
			</Section>
			<ServiceHealth />
		</>
	);
}
