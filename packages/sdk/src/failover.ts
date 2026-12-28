import type { ReadSource } from "./read-source.ts";
import type { IndexerHealth } from "./types.ts";

export type SourceKind = "indexer" | "chain";

export type Freshness = Pick<IndexerHealth, "headBlock" | "chainHeadBlock"> &
	Partial<Pick<IndexerHealth, "lagBlocks">>;

export interface SourceIdentity {
	readonly id: string;
	readonly label: string;
	readonly kind: SourceKind;
}

export interface SourceHandle<Source> extends SourceIdentity {
	readonly source: Source;
	readonly freshness: () => Promise<Freshness>;
}

export interface SourceFailure extends SourceIdentity {
	readonly reason: string;
}

export interface Provenance extends SourceIdentity {
	readonly freshness: Freshness | null;
	readonly lagBlocks: bigint;
	readonly stale: boolean;
	readonly failures: readonly SourceFailure[];
}

export type Sourced<T> = {
	readonly data: T;
	readonly provenance: Provenance;
};

export type ReadRequirement = {
	readonly indexerOnly: boolean;
	readonly probeTimeoutMs?: number;
};

export const MAX_INDEXER_LAG_BLOCKS = 12n;
const ZERO_BLOCKS = 0n;
const DEFAULT_FRESHNESS_PROBE_TIMEOUT_MS = 3_000;

export class ReadUnavailableError extends Error {
	readonly failures: readonly SourceFailure[];
	readonly indexerOnly: boolean;

	constructor(failures: readonly SourceFailure[], indexerOnly: boolean) {
		super(
			failures
				.map((failure) => `${failure.label}: ${failure.reason}`)
				.join("; ") ||
				(indexerOnly
					? "no indexer source configured"
					: "no data source configured"),
		);
		this.name = "ReadUnavailableError";
		this.failures = failures;
		this.indexerOnly = indexerOnly;
	}
}

function reasonOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

type FreshnessAssessment = Pick<
	Provenance,
	"freshness" | "lagBlocks" | "stale"
>;

interface Candidate<Source> extends FreshnessAssessment {
	readonly handle: SourceHandle<Source>;
}

async function probeFreshness<Source>(
	handle: SourceHandle<Source>,
	timeoutMs: number,
): Promise<Freshness> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			Promise.resolve().then(() => handle.freshness()),
			new Promise<never>((_, reject) => {
				timer = setTimeout(
					() =>
						reject(new Error(`Freshness probe timed out after ${timeoutMs}ms`)),
					timeoutMs,
				);
			}),
		]);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}

function assessLag(
	headBlock: bigint,
	chainHeadBlock: bigint,
	reportedLag: bigint = ZERO_BLOCKS,
): Pick<Provenance, "lagBlocks" | "stale"> {
	const headLag =
		chainHeadBlock > headBlock ? chainHeadBlock - headBlock : ZERO_BLOCKS;
	const lagBlocks = reportedLag > headLag ? reportedLag : headLag;
	return {
		lagBlocks,
		stale: lagBlocks > MAX_INDEXER_LAG_BLOCKS,
	};
}

export function provenanceAtBlock(
	provenance: Provenance,
	asOfBlock: bigint,
): Provenance {
	if (provenance.kind !== "indexer" || provenance.freshness === null) {
		return provenance;
	}
	const chainHeadBlock = provenance.freshness.chainHeadBlock;
	const { lagBlocks, stale } = assessLag(asOfBlock, chainHeadBlock);
	return {
		...provenance,
		freshness: {
			headBlock: asOfBlock,
			chainHeadBlock,
		},
		lagBlocks,
		stale,
	};
}

async function assess<Source>(
	handles: readonly SourceHandle<Source>[],
	failures: SourceFailure[],
	probeTimeoutMs: number,
): Promise<Candidate<Source>[]> {
	const settled = await Promise.all(
		handles.map(async (handle) => {
			try {
				return {
					handle,
					ok: true as const,
					freshness: await probeFreshness(handle, probeTimeoutMs),
				};
			} catch (error) {
				return { handle, ok: false as const, reason: reasonOf(error) };
			}
		}),
	);
	let chainHead: bigint | null = null;
	for (const entry of settled) {
		if (entry.handle.kind === "chain" && entry.ok) {
			chainHead = entry.freshness.headBlock;
			break;
		}
	}
	const candidates: Candidate<Source>[] = [];
	for (const entry of settled) {
		if (entry.handle.kind === "chain") {
			candidates.push({
				handle: entry.handle,
				freshness: null,
				lagBlocks: 0n,
				stale: false,
			});
			continue;
		}
		if (!entry.ok) {
			failures.push({
				id: entry.handle.id,
				label: entry.handle.label,
				kind: entry.handle.kind,
				reason: entry.reason,
			});
			continue;
		}
		const head =
			chainHead !== null && chainHead > entry.freshness.chainHeadBlock
				? chainHead
				: entry.freshness.chainHeadBlock;
		const { lagBlocks, stale } = assessLag(
			entry.freshness.headBlock,
			head,
			entry.freshness.lagBlocks,
		);
		candidates.push({
			handle: entry.handle,
			freshness: {
				headBlock: entry.freshness.headBlock,
				chainHeadBlock: head,
				...(entry.freshness.lagBlocks !== undefined
					? { lagBlocks: entry.freshness.lagBlocks }
					: {}),
			},
			lagBlocks,
			stale,
		});
	}
	return candidates;
}

function preferenceOrder<Source>(
	candidates: Candidate<Source>[],
	indexerOnly: boolean,
): Candidate<Source>[] {
	const freshIndexers = candidates.filter(
		(c) => c.handle.kind === "indexer" && !c.stale,
	);
	const chain = indexerOnly
		? []
		: candidates.filter((c) => c.handle.kind === "chain");
	const staleIndexers = candidates.filter(
		(c) => c.handle.kind === "indexer" && c.stale,
	);
	return [...freshIndexers, ...chain, ...staleIndexers];
}

export async function readWithFailover<Source, T>(
	handles: readonly SourceHandle<Source>[],
	operation: (source: Source) => Promise<T>,
	{
		indexerOnly,
		probeTimeoutMs = DEFAULT_FRESHNESS_PROBE_TIMEOUT_MS,
	}: ReadRequirement,
): Promise<Sourced<T>> {
	const failures: SourceFailure[] = [];
	const candidates = preferenceOrder(
		await assess(handles, failures, probeTimeoutMs),
		indexerOnly,
	);
	for (const { handle, freshness, lagBlocks, stale } of candidates) {
		try {
			const data = await operation(handle.source);
			const provenance: Provenance = {
				id: handle.id,
				label: handle.label,
				kind: handle.kind,
				freshness,
				lagBlocks,
				stale,
				failures,
			};
			return { data, provenance };
		} catch (error) {
			failures.push({
				id: handle.id,
				label: handle.label,
				kind: handle.kind,
				reason: reasonOf(error),
			});
		}
	}
	throw new ReadUnavailableError(failures, indexerOnly);
}

export function createIndexerSourceHandle(
	id: string,
	label: string,
	source: ReadSource,
): SourceHandle<ReadSource> {
	return {
		id,
		label,
		kind: "indexer",
		source,
		freshness: async () => {
			const health = await source.getHealth();
			if (!health.healthy) {
				throw new Error(health.lastError ?? "indexer reported unhealthy");
			}
			return {
				headBlock: health.headBlock,
				chainHeadBlock: health.chainHeadBlock,
				lagBlocks: health.lagBlocks,
			};
		},
	};
}
