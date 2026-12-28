import type { Page } from "@playwright/test";
import * as sdk from "@truth-post/sdk";
import {
	appealChainsAbi,
	cancelReasonCode,
	roundStatusCode,
	seatOutcomeCode,
} from "@truth-post/sdk/abis";
import { getSyntheticAccount } from "@truth-post/stack/config";
import type { SeedManifest } from "@truth-post/stack/seed";
import {
	type Address,
	createPublicClient,
	createWalletClient,
	formatEther,
	http,
	keccak256,
	stringToHex,
} from "viem";
import { foundry } from "viem/chains";
import {
	expect,
	type IsolatedStackHandle,
	startIsolatedStack,
	test,
} from "./fixtures.ts";

const OPEN_ALL_DUE = 32n;
const NEXT_BLOCK_SECONDS = 1;
const CONNECT_WALLET = "Connect wallet";
const SWITCH_ACCOUNT = "Switch account";
const PROPOSE_POSITION = "Propose position";
const SCORE = {
	committed: "0.600",
	forged: "0.100",
	leaked: "0.420",
	upheld: "0.25",
	contested: "0.85",
} as const;
const thousandths = (score: string) =>
	Math.round(Number(score) * sdk.REPORT_GRID);
const hundredths = (score: string) =>
	Math.round(Number(score) * sdk.PROPOSAL_GRID);

const STACK_BOOT_MS = 300_000;
const JOURNEY_MS = 180_000;
const SERVICE_READY_MS = 90_000;

let stack: IsolatedStackHandle;
let seed: SeedManifest;

test.describe.configure({ mode: "serial", timeout: JOURNEY_MS });
test.beforeAll(async () => {
	test.setTimeout(STACK_BOOT_MS);
	stack = await startIsolatedStack({ readyTimeoutMs: SERVICE_READY_MS });
	if (!stack.seed) throw new Error("The isolated stack was not seeded.");
	seed = stack.seed;
});
test.afterAll(async () => {
	await stack?.stop();
});

function protocol() {
	const transport = http(stack.urls.rpc);
	const publicClient = createPublicClient({ chain: foundry, transport });
	const { deployment } = stack;
	const read = sdk.createContractReads({ publicClient, deployment });
	async function send(call: sdk.PreparedCall, from: Address) {
		const walletClient = createWalletClient({
			account: from,
			chain: foundry,
			transport,
		});
		const tx = await sdk.submitPreparedCall({
			publicClient,
			walletClient,
			call,
		});
		const receipt = await tx.waitForReceipt();
		expect(receipt.status, tx.hash).toBe("success");
		return receipt;
	}
	async function travelTo(deadline: bigint) {
		const { timestamp } = await publicClient.getBlock();
		if (deadline > timestamp)
			await stack.chain.advanceTime(Number(deadline - timestamp), {
				waitForIndexers: true,
			});
	}
	return { deployment, publicClient, read, send, travelTo };
}

const salted = (roundId: bigint, curator: Address) =>
	keccak256(stringToHex(`curation/${roundId}/${curator}`));

async function commitDirectly(
	roundId: bigint,
	curator: Address,
	score: string,
) {
	const { deployment, send } = protocol();
	const opening = {
		salt: salted(roundId, curator),
		reportThousandths: thousandths(score),
	};
	const commitment = sdk.computeCommitmentHash({
		chainId: deployment.chainId,
		engine: deployment.addresses.relevanceEngine,
		curator,
		roundId,
		...opening,
	});
	await send(sdk.prepareCommit({ deployment, roundId, commitment }), curator);
	return opening;
}

type Opening = Awaited<ReturnType<typeof commitDirectly>>;

async function rule(roundId: bigint, score: string, caller: Address) {
	const { deployment, read, send, travelTo } = protocol();
	const drafted = await read.draftedCurators(roundId);
	const openings = new Map<Address, Opening>();
	for (const curator of drafted)
		openings.set(curator, await commitDirectly(roundId, curator, score));
	await travelTo((await read.round(roundId)).timetable.commitDeadline);
	for (const [curator, opening] of openings)
		await send(sdk.prepareReveal({ deployment, roundId, ...opening }), curator);
	await travelTo((await read.round(roundId)).timetable.proofCutoff);
	await send(sdk.prepareComplete({ deployment, roundId }), caller);
}

function roundPath(poolId: bigint, claimId: bigint, roundId: bigint) {
	return `/pools/${poolId}/claims/${claimId}/rounds/${roundId}`;
}

function twoOrMore(curators: readonly Address[]) {
	const [first, second, ...rest] = curators;
	if (!first || !second)
		throw new Error("The jury drew fewer than two curators.");
	return [first, second, ...rest] as const;
}

async function freshRound() {
	const { deployment, read, send } = protocol();
	const template = BigInt(seed.claimIds.noAssessment);
	const [{ poolId, author, authorBondWei, currentRevision }] =
		await read.claim(template);
	const { content } = await read.revision(template, currentRevision);
	const params = (await read.pool(poolId)).config.relevance;
	await send(
		sdk.prepareTopUp({
			deployment,
			poolId,
			value: sdk.deriveRoundRewardFloorWei(
				params.roundTargetSize,
				params.ethFeePerSeatWei,
			),
		}),
		author,
	);
	const receipt = await send(
		sdk.prepareCreateClaim({
			deployment,
			poolId,
			content,
			value: authorBondWei,
		}),
		author,
	);
	const claimId = sdk.publishedClaimId(deployment, receipt);
	if (claimId === undefined) throw new Error("The claim was not published.");
	await send(
		sdk.prepareProcessDue({ deployment, poolId, maxItems: OPEN_ALL_DUE }),
		author,
	);
	const roundId = await read.activeOrdinaryRound(poolId, claimId);
	expect(roundId).toBeGreaterThan(0n);
	await stack.chain.advanceTime(NEXT_BLOCK_SECONDS);
	await send(sdk.prepareDraft({ deployment, roundId }), author);
	await stack.chain.waitForIndexers();
	return {
		roundId,
		poolId,
		author,
		drafted: twoOrMore(await read.draftedCurators(roundId)),
		path: roundPath(poolId, claimId, roundId),
		timetable: async () => (await read.round(roundId)).timetable,
	};
}

async function transact(
	page: Page,
	label: string,
	scope = page.locator("main"),
) {
	const form = scope.getByRole("form", { name: label });
	await form.getByRole("button", { name: label, exact: true }).click();
	const dialog = page.getByRole("dialog", { name: label });
	const confirm = dialog.getByRole("button", { name: "Confirm transaction" });
	const refusal = form.getByRole("alert").or(dialog.getByRole("alert"));
	await expect(confirm.or(refusal)).toBeVisible();
	if (await refusal.isVisible())
		throw new Error(`${label} was refused: ${await refusal.innerText()}`);
	await confirm.click();
	await expect(dialog.getByText("Transaction confirmed")).toBeVisible();
	await dialog.getByRole("button", { name: "Done" }).click();
	await stack.chain.waitForIndexers();
	await refresh(page);
}

async function refresh(page: Page) {
	const account = await page
		.getByRole("button", { name: SWITCH_ACCOUNT, exact: true })
		.getAttribute("title");
	await page.reload();
	if (account) await switchTo(page, account as Address);
}

async function visitAs(page: Page, path: string, account: Address) {
	await page.goto(`${stack.baseURL}${path}`);
	await switchTo(page, account);
}

async function switchTo(page: Page, account: Address) {
	const connect = page.getByRole("button", {
		name: CONNECT_WALLET,
		exact: true,
	});
	const switcher = page.getByRole("button", {
		name: SWITCH_ACCOUNT,
		exact: true,
	});
	await expect(connect.or(switcher)).toBeVisible();
	await stack.wallet(page).connectSynthetic(account);
}

test("appeal backers fund a contest, and the upheld position's backer collects the settled payout", async ({
	page,
}) => {
	const { deployment, read, send, travelTo } = protocol();
	const levelId = BigInt(seed.levelIds.admission);
	const level = await read.level(levelId);
	const target = formatEther(level.positionTargetWei);
	const claimId = BigInt(seed.claimIds.admission);
	const [{ poolId }] = await read.claim(claimId);
	const originPath = roundPath(
		poolId,
		claimId,
		BigInt(seed.roundIds.admission),
	);
	const kofi = getSyntheticAccount("backerKofi").address;
	const lina = getSyntheticAccount("backerLina").address;

	const position = (score: string) =>
		page
			.getByRole("list", { name: /^Score positions at level / })
			.getByRole("listitem")
			.filter({ hasText: `Position proposing ${score}` });

	await visitAs(page, originPath, kofi);
	const proposal = page.getByRole("form", { name: PROPOSE_POSITION });
	await proposal.getByLabel("Proposed score").fill(SCORE.upheld);
	await proposal.getByLabel("Contribution (ETH)").fill(target);
	await transact(page, PROPOSE_POSITION);
	await switchTo(page, lina);
	const contested = position(SCORE.contested);
	await contested.getByLabel("Contribution (ETH)").fill(target);
	await transact(page, "Contribute", contested);

	await travelTo(level.admissionClosesAt);
	await send(
		sdk.prepareTopUp({
			deployment,
			poolId,
			value: level.feeCeilingWei,
		}),
		kofi,
	);
	await refresh(page);
	await transact(page, "Schedule appeal jury");
	const appealRoundId = await read.currentAttempt(
		(await read.level(levelId)).juryId,
	);
	await stack.chain.advanceTime(NEXT_BLOCK_SECONDS);
	await send(sdk.prepareDraft({ deployment, roundId: appealRoundId }), kofi);
	await rule(appealRoundId, SCORE.upheld, kofi);
	const next = await read.level(await read.levelReferencing(appealRoundId));
	await travelTo(next.admissionClosesAt);

	await refresh(page);
	const [accepted] = await protocol().publicClient.getContractEvents({
		address: deployment.addresses.appealChains,
		abi: appealChainsAbi,
		eventName: "ContributionAccepted",
		args: {
			backer: kofi,
			positionId: await read.positionOf(levelId, hundredths(SCORE.upheld)),
		},
		fromBlock: BigInt(deployment.deploymentBlock),
	});
	const contribution = accepted?.args.contributionId;
	if (contribution === undefined)
		throw new Error("The upheld position has no contribution from Kofi.");
	const owed = await read.contributionEntitlement(contribution);
	expect(owed.kind).toBe("Payout");
	await switchTo(page, kofi);
	await transact(page, "Claim payout", position(SCORE.upheld));
	expect((await read.contributionEntitlement(contribution)).collected).toBe(
		true,
	);
	expect((await read.level(levelId)).settled).toBe(true);
});

test("a drafted curator commits a score and reveals it after the commit window", async ({
	page,
}) => {
	const round = await freshRound();
	const [curator] = round.drafted;
	await visitAs(page, round.path, curator);
	await page.getByLabel("Relevance score").fill(SCORE.committed);
	await transact(page, "Commit score");
	await protocol().travelTo((await round.timetable()).commitDeadline);
	await refresh(page);
	await transact(page, "Reveal score");
	await expect(
		page.getByText("Score revealed. There is no further vote for this round."),
	).toBeVisible();
	expect(await protocol().read.seat(round.roundId, curator)).toMatchObject({
		revealed: true,
		reportThousandths: thousandths(SCORE.committed),
	});
});

test("a forged opening is refused, and no reveal is offered after the reveal deadline", async ({
	page,
}) => {
	const { read, travelTo } = protocol();
	const round = await freshRound();
	const [curator] = round.drafted;
	const { salt } = await commitDirectly(
		round.roundId,
		curator,
		SCORE.committed,
	);
	await travelTo((await round.timetable()).commitDeadline);
	await visitAs(page, round.path, curator);
	const passphrase = "opening backup passphrase";
	const commitment = (await read.seat(round.roundId, curator)).commitment;
	const restore = async (score: string) => {
		const backup = await page.evaluate(
			async ({ path, ref, vote, passphrase }) => {
				const vault: typeof import("../apps/web/src/actions/openings.ts") =
					await import(path);
				return vault.exportOpening(ref, vote, passphrase);
			},
			{
				path: "/src/actions/openings.ts",
				ref: {
					deploymentId: stack.deployment.deploymentId,
					roundId: round.roundId,
					account: curator,
					commitment,
				},
				vote: { score: thousandths(score), salt },
				passphrase,
			},
		);
		await page.getByLabel("Encrypted backup").setInputFiles({
			name: "opening.json",
			mimeType: "application/json",
			buffer: Buffer.from(backup),
		});
		await page.getByLabel("Backup passphrase").fill(passphrase);
		await page.getByRole("button", { name: "Restore opening" }).click();
	};
	const reveal = page.getByRole("button", { name: "Reveal score" });

	await restore(SCORE.forged);
	await expect(page.getByRole("alert")).toContainText("do not match");
	await expect(reveal).toHaveCount(0);
	await restore(SCORE.committed);
	await expect(reveal).toBeVisible();

	await travelTo((await round.timetable()).revealDeadline);
	await refresh(page);
	await expect(page.getByText("Reporting has closed.")).toBeVisible();
	await expect(reveal).toHaveCount(0);
	expect((await read.seat(round.roundId, curator)).revealed).toBe(false);
});

test("a round without quorum is cancelled and returns only the revealers' locks", async ({
	page,
}) => {
	const { deployment, read, send, travelTo } = protocol();
	const round = await freshRound();
	const [revealer, absent] = round.drafted;
	const opening = await commitDirectly(
		round.roundId,
		revealer,
		SCORE.committed,
	);
	await travelTo((await round.timetable()).commitDeadline);
	await send(
		sdk.prepareReveal({ deployment, roundId: round.roundId, ...opening }),
		revealer,
	);
	await travelTo((await round.timetable()).proofCutoff);
	await visitAs(page, round.path, round.author);
	await transact(page, "Issue ruling");
	await expect(page.getByText("Reason: Quorum failed.")).toBeVisible();
	await transact(page, "Settle seats");
	expect(await read.round(round.roundId)).toMatchObject({
		status: roundStatusCode.Cancelled,
		cancelReason: cancelReasonCode.QuorumFailed,
	});
	expect((await read.seat(round.roundId, revealer)).outcome).toBe(
		seatOutcomeCode.ReturnedAfterFailedRound,
	);
	expect((await read.seat(round.roundId, absent)).outcome).toBe(
		seatOutcomeCode.NonParticipant,
	);
});

test("a reporter proves a leaked opening and is credited the penalty at seat settlement", async ({
	page,
}) => {
	const { read, travelTo } = protocol();
	const round = await freshRound();
	const [accused] = round.drafted;
	const { salt } = await commitDirectly(round.roundId, accused, SCORE.leaked);
	const reporter = getSyntheticAccount("reporterMarco").address;
	const before = await read.rewardBalance(round.poolId, reporter);
	await visitAs(page, round.path, reporter);
	await page.getByText("Report a leak").click();
	await page.getByLabel("Reporting method").selectOption("Report openly");
	await page.getByLabel("Accused curator").fill(accused);
	await page.getByLabel("Leaked score").fill(SCORE.leaked);
	await page.getByLabel("Leaked salt").fill(salt);
	await transact(page, "Report leak");
	const seat = await read.seat(round.roundId, accused);
	expect(seat.leakReporter).toBe(reporter);
	await travelTo((await round.timetable()).proofCutoff);
	await refresh(page);
	await transact(page, "Issue ruling");
	const { relevance } = (await read.pool(round.poolId)).config;
	await transact(page, "Settle seats");
	expect((await read.rewardBalance(round.poolId, reporter)) - before).toBe(
		BigInt(relevance.leakSlashMultiplier) * seat.seats * relevance.seatSize,
	);
});
