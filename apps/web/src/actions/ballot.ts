import { computeCommitmentHash, type DeploymentConfig } from "@truth-post/sdk";
import type { Address, Hex } from "viem";
import type { Opening, OpeningRef } from "./openings.ts";

type Scope = {
	deployment: Pick<DeploymentConfig, "chainId" | "deploymentId"> & {
		addresses: { relevanceEngine: Address };
	};
	roundId: bigint;
	account: Address;
};
export function ballotRef(
	{ deployment, roundId, account }: Scope,
	vote: Opening,
): OpeningRef {
	return {
		deploymentId: deployment.deploymentId,
		roundId,
		account,
		commitment: computeCommitmentHash({
			chainId: deployment.chainId,
			engine: deployment.addresses.relevanceEngine,
			roundId,
			curator: account,
			reportThousandths: vote.score,
			salt: vote.salt,
		}),
	};
}
export function verifyOpening(scope: Scope, expected: Hex, vote: Opening) {
	if (
		ballotRef(scope, vote).commitment.toLowerCase() !== expected.toLowerCase()
	)
		throw new Error(
			"The score and salt do not match this on-chain commitment.",
		);
}
