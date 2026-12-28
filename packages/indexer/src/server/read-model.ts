import type { Claim, ReadSource } from "@truth-post/sdk";

export interface ReadModel extends ReadSource {
	setFollowPaused?(paused: boolean): void | Promise<void>;
	getSnapshotAt?(block: bigint): ReadSource | null | Promise<ReadSource | null>;
	listClaims?(
		deploymentId?: string,
		poolId?: bigint,
	): Promise<readonly Claim[]>;
}
