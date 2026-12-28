import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Address } from "viem";
import {
	DEPLOYMENT_ADDRESS_KEYS,
	deriveDeploymentId,
	parseDeploymentConfig,
} from "../src/index.ts";

const LOCAL_CHAIN_ID = 31337;
const ADDRESS_HEX_LENGTH = 40;
const EXPLICIT_DEPLOYMENT_ID = "custom-deployment";

function makeAddresses(): Record<string, Address> {
	const addresses: Record<string, Address> = {};
	DEPLOYMENT_ADDRESS_KEYS.forEach((key, index) => {
		const hex = (index + 1).toString(16).padStart(ADDRESS_HEX_LENGTH, "0");
		addresses[key] = `0x${hex}` as Address;
	});
	return addresses;
}

function validRawDeployment(includeDeploymentId: boolean) {
	const addresses = makeAddresses();
	return {
		...(includeDeploymentId ? { deploymentId: EXPLICIT_DEPLOYMENT_ID } : {}),
		chainId: LOCAL_CHAIN_ID,
		deploymentBlock: 1,
		newsPoolId: 1,
		profile: "development",
		developmentAdapters: {
			arbitrator: true,
			randomness: true,
			utilityToken: true,
		},
		addresses,
	};
}

describe("DeploymentConfig parsing", () => {
	it("parses valid records, preserves explicit deploymentId, derives when omitted, and rejects malformed inputs", () => {
		const withId = validRawDeployment(true);
		const parsed = parseDeploymentConfig(withId);
		assert.equal(parsed.chainId, LOCAL_CHAIN_ID);
		assert.equal(parsed.deploymentBlock, 1);
		assert.equal(parsed.newsPoolId, 1);
		assert.equal(parsed.deploymentId, EXPLICIT_DEPLOYMENT_ID);

		const derived = parseDeploymentConfig(validRawDeployment(false));
		const expectedDerivedId = `${String(LOCAL_CHAIN_ID)}:${derived.addresses.poolRegistry.toLowerCase()}`;
		assert.equal(derived.deploymentId, expectedDerivedId);
		assert.equal(
			deriveDeploymentId(LOCAL_CHAIN_ID, derived.addresses.poolRegistry),
			expectedDerivedId,
		);

		const invalidAddress = {
			...withId,
			addresses: { ...withId.addresses, claimRegistry: "not-an-address" },
		};
		assert.throws(
			() => parseDeploymentConfig(invalidAddress),
			/claimRegistry/i,
		);

		const missingAdapter = {
			...withId,
			developmentAdapters: { arbitrator: true, randomness: true },
		};
		assert.throws(() => parseDeploymentConfig(missingAdapter), /utilityToken/i);

		const unsafeChain = {
			...withId,
			chainId: Number.MAX_SAFE_INTEGER + 1,
		};
		assert.throws(() => parseDeploymentConfig(unsafeChain), /chainId/i);
	});
});
