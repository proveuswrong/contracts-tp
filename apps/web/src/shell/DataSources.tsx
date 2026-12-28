import type { FetchAttempt } from "@truth-post/content";
import type { Provenance } from "@truth-post/sdk";
import { formatInteger, provenanceAtBlock } from "@truth-post/sdk";
import { classes } from "../ui/classes.ts";
import { Button } from "../ui/index.ts";
import { useShell } from "./ShellContext.tsx";
import type { ReadAnswer } from "./useRead.ts";

function skipped(provenance: Provenance): string {
	return provenance.failures
		.map((failure) => `${failure.label}: ${failure.reason}`)
		.join("; ");
}

/**
 * Where the page's record came from and how fresh it is, announced politely when it changes,
 * with a control that re-reads every record on the page. `asOfBlock` is the block the record
 * itself was computed at; without it, the source's block from the check before the read is a
 * lower bound.
 */
export function DataSources({
	answer: { provenance: probed, refreshing },
	asOfBlock,
}: {
	answer: ReadAnswer<unknown>;
	asOfBlock?: bigint;
}) {
	const { refresh } = useShell();
	const provenance =
		asOfBlock === undefined ? probed : provenanceAtBlock(probed, asOfBlock);
	const freshness = provenance.freshness;
	const degraded =
		provenance.stale ||
		provenance.failures.length > 0 ||
		provenance.kind === "chain";
	return (
		<div
			className={classes("data-sources", degraded && "data-sources--degraded")}
		>
			<div role="status" aria-label="Data sources">
				<p>
					Read from <strong>{provenance.label}</strong>
					{asOfBlock !== undefined ? (
						<> at block {formatInteger(asOfBlock)}</>
					) : freshness ? (
						<>, synced to at least block {formatInteger(freshness.headBlock)}</>
					) : null}
					{provenance.lagBlocks > 0n ? (
						<>, {formatInteger(provenance.lagBlocks)} blocks behind the chain</>
					) : null}
					.
					{provenance.stale
						? " This record is stale: newer events may be missing."
						: null}
					{provenance.kind === "chain"
						? " No indexer could answer with fresh data, so this page is assembled from the chain directly."
						: null}
					{refreshing ? " Refreshing…" : null}
				</p>
				{provenance.failures.length > 0 ? (
					<p className="data-sources__detail">
						Skipped: {skipped(provenance)}.
					</p>
				) : null}
			</div>
			<Button onClick={refresh}>Refresh</Button>
		</div>
	);
}

/**
 * Names each gateway that failed before content was served and, if one then succeeded, the
 * gateway that served verified content; renders nothing when the first attempt succeeded.
 */
export function GatewayNote({
	attempts,
	gatewayLabel,
}: {
	attempts: readonly FetchAttempt[];
	gatewayLabel: (id: string) => string;
}) {
	const served = attempts.find((attempt) => attempt.ok);
	const failed = served
		? attempts.slice(0, attempts.indexOf(served))
		: attempts;
	if (failed.length === 0) return null;
	return (
		<p className="meta">
			{failed
				.map(
					(attempt) =>
						`${gatewayLabel(attempt.gatewayId)} failed (${attempt.error ?? "no response"})`,
				)
				.join("; ")}
			.{" "}
			{served
				? `Served by ${gatewayLabel(served.gatewayId)} and verified against its content identifier.`
				: null}
		</p>
	);
}
