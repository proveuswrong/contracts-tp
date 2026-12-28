import assert from "node:assert/strict";
import test from "node:test";
import { foundry } from "viem/chains";
import { ballotRef, verifyOpening } from "./ballot.ts";

const scope = {
	deployment: {
		chainId: foundry.id,
		deploymentId: "local",
		addresses: {
			relevanceEngine: "0x0000000000000000000000000000000000000002",
		},
	},
	roundId: 107n,
	account: "0x0000000000000000000000000000000000000001",
} as const;
const vote = {
	score: 1000,
	salt: "0x1230000000000000000000000000000000000000000000000000000000000000",
} as const;

test("a curator opening reproduces the Foundry encoding of RelevanceHashes.commitment, bound to this deployment and account", () => {
	const ref = ballotRef(scope, vote);
	assert.equal(
		ref.commitment,
		"0x5d5859d273120861ff48ba213ce4a889474c0d4f6713c8597e6a95e34a6e36a2",
	);
	verifyOpening(scope, ref.commitment, vote);
	assert.throws(
		() =>
			verifyOpening(
				{
					...scope,
					deployment: {
						...scope.deployment,
						chainId: scope.deployment.chainId + 1,
					},
				},
				ref.commitment,
				vote,
			),
		/commitment/,
	);
	assert.throws(
		() => verifyOpening({ ...scope, roundId: 23n }, ref.commitment, vote),
		/commitment/,
	);
	assert.throws(
		() =>
			verifyOpening(
				{ ...scope, account: scope.deployment.addresses.relevanceEngine },
				ref.commitment,
				vote,
			),
		/commitment/,
	);
	assert.throws(
		() => verifyOpening(scope, ref.commitment, { ...vote, score: 0 }),
		/commitment/,
	);
});
