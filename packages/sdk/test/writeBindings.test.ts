import assert from "node:assert/strict";
import test from "node:test";
import {
	createContractReads,
	DEPLOYMENT_ADDRESS_KEYS,
	DEVELOPMENT_ADAPTER_KEYS,
	feeCollectionResult,
	filedChallengeResult,
	fundingResult,
	parseDeploymentConfig,
	prepareApprove,
	prepareCollectContribution,
	prepareCollectContributions,
	prepareFileChallenge,
	prepareGiveRuling,
	prepareMint,
	readCollectionReceipt,
} from "@truth-post/sdk";
import {
	adjudicationOutcomeNames,
	appealChainsAbi,
	arbitratorAbi,
	challengeManagerAbi,
	challengeStatusCode,
	entitlementKindCode,
	entitlementKindNames,
	poolBudgetLedgerAbi,
	reasonTypeNames,
	utilityTokenAbi,
} from "@truth-post/sdk/abis";
import {
	type AbiEvent,
	createPublicClient,
	custom,
	decodeFunctionData,
	encodeAbiParameters,
	encodeEventTopics,
	encodeFunctionResult,
	getAbiItem,
	type Log,
	numberToHex,
	size,
	zeroAddress,
	zeroHash,
} from "viem";
import { foundry } from "viem/chains";

const deployment = parseDeploymentConfig({
	chainId: foundry.id,
	deploymentBlock: 0,
	newsPoolId: 1,
	profile: "development",
	developmentAdapters: Object.fromEntries(
		DEVELOPMENT_ADAPTER_KEYS.map((key) => [key, true]),
	),
	addresses: Object.fromEntries(
		DEPLOYMENT_ADDRESS_KEYS.map((key, index) => [
			key,
			numberToHex(index + 1, { size: size(zeroAddress) }),
		]),
	),
});
test("prepared challenge preserves its destination, payment and reason; local simulation requires both development flags and the local network", () => {
	const filing = {
		deployment,
		claimId: 18n,
		reasonType: "TemplateViolation",
		challengedProposition: "No train crossed.",
		counterEvidence: { uriOrCid: "ipfs://example", contentHash: zeroHash },
		value: 43n,
	} as const;
	const call = prepareFileChallenge(filing);
	assert.equal(call.address, deployment.addresses.challengeManager);
	assert.equal(call.value, filing.value);
	assert.equal(call.chainId, deployment.chainId);
	const decoded = decodeFunctionData({
		abi: challengeManagerAbi,
		data: call.data,
	});
	assert.equal(decoded.functionName, "fileChallenge");
	assert.deepEqual(decoded.args, [
		filing.claimId,
		reasonTypeNames.indexOf(filing.reasonType),
		filing.challengedProposition,
		filing.counterEvidence,
	]);
	const simulation = {
		deployment,
		externalDisputeId: 7n,
		ruling: "Debunked",
		appealWindowSeconds: 11n,
	} as const;
	const ruling = decodeFunctionData({
		abi: arbitratorAbi,
		data: prepareGiveRuling(simulation).data,
	});
	assert.equal(ruling.functionName, "giveRuling");
	assert.equal(
		adjudicationOutcomeNames[Number(ruling.args[1])],
		simulation.ruling,
	);
	for (const change of [
		{ chainId: deployment.chainId + 1 },
		{ profile: "reference" as const },
		{
			developmentAdapters: {
				...deployment.developmentAdapters,
				arbitrator: false,
			},
		},
	]) {
		assert.throws(
			() =>
				prepareGiveRuling({
					...simulation,
					deployment: { ...deployment, ...change },
				}),
			/local development adapter/,
		);
	}
});

test("the development faucet cannot run on a reference deployment or a non-test token; staking approval remains available", () => {
	const to = deployment.addresses.stakeLedger;
	const amount = 220n;
	const call = prepareMint({ deployment, to, amount });
	assert.equal(call.address, deployment.addresses.utilityToken);
	const mint = decodeFunctionData({ abi: utilityTokenAbi, data: call.data });
	assert.equal(mint.functionName, "mint");
	assert.deepEqual(mint.args, [to, amount]);
	for (const change of [
		{ profile: "reference" as const },
		{ chainId: deployment.chainId + 1 },
		{
			developmentAdapters: {
				...deployment.developmentAdapters,
				utilityToken: false,
			},
		},
	]) {
		const target = { ...deployment, ...change };
		assert.throws(
			() => prepareMint({ deployment: target, to, amount }),
			/local development adapter/,
		);
		const approval = prepareApprove({
			deployment: target,
			spender: to,
			amount,
		});
		assert.equal(approval.address, target.addresses.utilityToken);
		const decoded = decodeFunctionData({
			abi: utilityTokenAbi,
			data: approval.data,
		});
		assert.equal(decoded.functionName, "approve");
		assert.deepEqual(decoded.args, [to, amount]);
	}
});

test("a chain response with an unknown entitlement code cannot be presented as a contribution payout", async () => {
	const contributionId = 12n;
	const amountWei = 81n;
	let code: number = entitlementKindCode.Refund;
	const publicClient = createPublicClient({
		chain: foundry,
		transport: custom(
			{
				async request({
					method,
					params,
				}: {
					method: string;
					params: [{ to: string; data: `0x${string}` }];
				}) {
					assert.equal(method, "eth_call");
					const [request] = params;
					assert.equal(
						request.to.toLowerCase(),
						deployment.addresses.appealChains.toLowerCase(),
					);
					const decoded = decodeFunctionData({
						abi: appealChainsAbi,
						data: request.data,
					});
					assert.equal(decoded.functionName, "entitlement");
					assert.deepEqual(decoded.args, [contributionId]);
					return encodeFunctionResult({
						abi: appealChainsAbi,
						functionName: "entitlement",
						result: [code, amountWei, false],
					});
				},
			},
			{ retryCount: 0 },
		),
	});
	const reads = createContractReads({ deployment, publicClient });
	assert.deepEqual(await reads.contributionEntitlement(contributionId), {
		kind: "Refund",
		amountWei,
		collected: false,
	});
	code = entitlementKindNames.length;
	await assert.rejects(
		reads.contributionEntitlement(contributionId),
		/Unknown contribution entitlement/,
	);
});

function logData(event: AbiEvent, fields: Record<string, unknown>) {
	const inputs = event.inputs.filter((input) => !input.indexed);
	return encodeAbiParameters(
		inputs,
		inputs.map(({ name }) => {
			assert.ok(name && Object.hasOwn(fields, name));
			return fields[name];
		}),
	);
}

test("successful receipt does not imply fee payment: only the configured ledger's event for this owner counts", () => {
	const owner = deployment.addresses.arbitrator;
	const receiver = deployment.addresses.claimRegistry;
	const amount = 23n;
	function log(
		eventName: "CollectionRejected" | "EntitlementCollected",
		address = deployment.addresses.poolBudgetLedger,
	): Log<bigint, number, false> {
		return {
			address,
			blockNumber: 1n,
			blockHash: zeroHash,
			transactionHash: zeroHash,
			logIndex: 0,
			transactionIndex: 0,
			removed: false,
			topics: encodeEventTopics({
				abi: poolBudgetLedgerAbi,
				eventName,
				args: { owner, receiver, caller: owner },
			}) as Log["topics"],
			data: logData(getAbiItem({ abi: poolBudgetLedgerAbi, name: eventName }), {
				amount,
			}),
		};
	}
	const unrelated = log("EntitlementCollected", zeroAddress);
	const failed = feeCollectionResult(
		deployment,
		{ logs: [unrelated, log("CollectionRejected")] },
		owner,
	);
	assert.equal(failed?.eventName, "CollectionRejected");
	assert.equal(failed.args.amount, amount);
	const paid = log("EntitlementCollected");
	assert.equal(
		feeCollectionResult(deployment, { logs: [paid] }, owner)?.args.receiver,
		receiver,
	);
	assert.equal(
		feeCollectionResult(deployment, { logs: [paid] }, receiver),
		undefined,
	);
	assert.equal(feeCollectionResult(deployment, { logs: [] }, owner), undefined);
});

test("appeal collections pair receipt events with the matching ordered occurrences and reject other deployments", async () => {
	const contributionId = 55n;
	const unknown = 99n;
	const receiver = deployment.addresses.arbitrator;
	const amountWei = 10n;
	const single = prepareCollectContribution({ deployment, contributionId });
	const batch = prepareCollectContributions({
		deployment,
		contributionIds: [unknown, contributionId, unknown],
	});
	const rejected = {
		address: batch.address,
		topics: encodeEventTopics({
			abi: appealChainsAbi,
			eventName: "CollectionFailed",
			args: { contributionId },
		}),
		data: logData(
			getAbiItem({ abi: appealChainsAbi, name: "CollectionFailed" }),
			{
				receiver,
				amountWei,
			},
		),
	};
	const tx = {
		to: batch.address,
		input: batch.data,
		blockHash: zeroHash,
		hash: zeroHash,
	};
	const receipt = {
		status: "0x1",
		blockNumber: "0x2",
		blockHash: zeroHash,
		transactionHash: zeroHash,
		to: tx.to,
		logs: [{ ...rejected, address: zeroAddress }, rejected],
	};
	const publicClient = createPublicClient({
		transport: custom({
			async request({ method }) {
				switch (method) {
					case "eth_chainId":
						return numberToHex(deployment.chainId);
					case "eth_getTransactionByHash":
						return tx;
					case "eth_getTransactionReceipt":
						return receipt;
					default:
						throw new Error(method);
				}
			},
		}),
	});
	const read = () =>
		readCollectionReceipt({ publicClient, deployment, hash: zeroHash });
	assert.deepEqual(await read(), [
		{ contributionId: unknown, status: "unpaid" },
		{ contributionId, status: "rejected", receiver, amountWei },
		{ contributionId: unknown, status: "unpaid" },
	]);
	tx.input = single.data;
	receipt.status = "0x0";
	receipt.logs = [];
	assert.deepEqual(await read(), [{ contributionId, status: "reverted" }]);
	tx.to = receipt.to = zeroAddress;
	await assert.rejects(read(), /collection/i);
});

test("filing and funding receipts identify the actual position for the reviewed party, never a different chain event", () => {
	const party = deployment.addresses.claimRegistry;
	const base = {
		blockNumber: 1n,
		blockHash: zeroHash,
		transactionHash: zeroHash,
		logIndex: 0,
		transactionIndex: 0,
		removed: false,
	} as const;
	const claimId = 13n;
	const challengeId = 22n;
	const event = getAbiItem({
		abi: challengeManagerAbi,
		name: "ChallengeUpdated",
	});
	const challenge = {
		...base,
		address: deployment.addresses.challengeManager,
		topics: encodeEventTopics({
			abi: challengeManagerAbi,
			eventName: event.name,
			args: { challengeId, claimId },
		}) as Log["topics"],
		data: logData(event, {
			data: {
				claimId,
				poolId: 1n,
				challenger: party,
				reasonType: 0,
				challengedProposition: "Test",
				challengedRevision: 5,
				challengedManifestCid: "example",
				quote: {
					bondAtChallengeOpenWei: 4n,
					counterStakeWei: 1n,
					challengeTaxWei: 0n,
					arbitrationFeeWei: 1n,
				},
				counterEvidenceId: 1n,
				queuePosition: 3n,
				status: challengeStatusCode.Queued,
				queuedAt: 2n,
				activatedAt: 0n,
				cancellationWindowEndsAt: 0n,
				linkedDisputeId: 0n,
				outcome: 0,
				source: 0,
			},
		}),
	};
	const positionId = 32n;
	const contributionEvent = getAbiItem({
		abi: appealChainsAbi,
		name: "ContributionAccepted",
	});
	const funding = {
		...base,
		address: deployment.addresses.appealChains,
		topics: encodeEventTopics({
			abi: appealChainsAbi,
			eventName: contributionEvent.name,
			args: { contributionId: 9n, positionId, backer: party },
		}) as Log["topics"],
		data: logData(contributionEvent, {
			acceptedWei: 7n,
			intervalStart: 11n,
			intervalEnd: 18n,
			returnedExcessWei: 3n,
		}),
	};
	const receipt = { logs: [challenge, funding] };
	const filed = filedChallengeResult(deployment, receipt, claimId, party);
	assert.equal(filed?.data.queuePosition, 3n);
	assert.equal(filed.data.challengedRevision, 5);
	assert.equal(
		filedChallengeResult(deployment, receipt, claimId, zeroAddress),
		undefined,
	);
	assert.equal(
		filedChallengeResult(deployment, receipt, claimId + 1n, party),
		undefined,
	);
	const accepted = fundingResult(deployment, receipt, party, positionId);
	assert.equal(accepted?.acceptedWei, 7n);
	assert.equal(accepted.returnedExcessWei, 3n);
	assert.equal(fundingResult(deployment, receipt, zeroAddress), undefined);
	assert.equal(
		fundingResult(deployment, receipt, party, positionId + 1n),
		undefined,
	);
});
