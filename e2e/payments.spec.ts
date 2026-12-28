import assert from "node:assert/strict";
import { expect, test } from "@playwright/test";
import {
	type PreparedCall,
	parseDeploymentConfig,
	prepareCollectFees,
	prepareSetFeeReceivingAddress,
	readCollectionReceipt,
	readFeePayment,
	submitPreparedCall,
} from "@truth-post/sdk";
import {
	getSyntheticAccount,
	STACK_CHAIN_ID,
	STACK_HOST,
	SYNTHETIC_ACCOUNTS,
} from "@truth-post/stack/config";
import { revertChain, snapshotChain } from "@truth-post/stack/rpc";
import {
	type Address,
	createPublicClient,
	createWalletClient,
	http,
	isHash,
} from "viem";
import { foundry } from "viem/chains";

const localReceiptPollMs = 100;

test("a bystander finds a rejected batch member without a wallet and retries only its unpaid fee", async ({
	page,
	request,
}) => {
	const deployment = parseDeploymentConfig(
		await (await request.get("/runtime-config.json")).json(),
	);
	assert.equal(deployment.profile, "development");
	assert.equal(deployment.chainId, STACK_CHAIN_ID);
	assert(
		deployment.rpcUrl && new URL(deployment.rpcUrl).hostname === STACK_HOST,
	);
	const chain = foundry;
	const transport = http(deployment.rpcUrl);
	const publicClient = createPublicClient({
		chain,
		transport,
		pollingInterval: localReceiptPollMs,
	});
	const fee = async (owner: Address) =>
		(await readFeePayment({ client: publicClient, config: deployment }, owner))
			.amountWei;
	async function send(account: Address, call: PreparedCall) {
		const tx = await submitPreparedCall({
			publicClient,
			walletClient: createWalletClient({ account, chain, transport }),
			call,
		});
		const receipt = await tx.waitForReceipt();
		expect(receipt.status).toBe("success");
		return receipt.transactionHash;
	}
	const balances = await Promise.all(
		SYNTHETIC_ACCOUNTS.map(async ({ address }) => ({
			address,
			amount: await fee(address),
		})),
	);
	const [blocked, payable] = balances.filter(({ amount }) => amount > 0n);
	assert(blocked && payable, "Seed at least two service fee entitlements");
	const payer = getSyntheticAccount("deployer").address;
	const redirect = (receiver: Address) =>
		send(
			blocked.address,
			prepareSetFeeReceivingAddress({ deployment, receiver }),
		);
	const snapshot = await snapshotChain(deployment.rpcUrl);
	try {
		const nonCollection = await redirect(deployment.addresses.utilityToken);
		const hash = await send(
			payer,
			prepareCollectFees({
				deployment,
				owners: [blocked.address, payable.address, payable.address],
			}),
		);
		expect(await fee(blocked.address)).toBe(blocked.amount);
		expect(await fee(payable.address)).toBe(0n);
		await redirect(blocked.address);

		await page.goto("/curate");
		const button = (name: string) =>
			page.getByRole("button", { name, exact: true });
		const field = page.getByLabel("Collection transaction hash");
		const lookup = async (input: string) => {
			await field.fill(input);
			await button("Check payments").click();
		};
		await lookup("0x12");
		await expect(
			page.getByRole("alert").filter({ hasText: /transaction hash starting/ }),
		).toBeVisible();
		await lookup(nonCollection);
		await expect(
			page
				.getByRole("alert")
				.filter({ hasText: /Could not verify this collection/ }),
		).toBeVisible();
		await lookup(hash);
		const members = page
			.getByRole("list", { name: "Payment outcomes" })
			.getByRole("listitem");
		await expect(members).toHaveCount(3);
		await expect(members.nth(0)).toContainText("Rejected");
		await expect(members.nth(0)).toContainText(
			deployment.addresses.utilityToken,
			{ ignoreCase: true },
		);
		await expect(members.nth(0)).toContainText(blocked.address, {
			ignoreCase: true,
		});
		await expect(members.nth(1)).toContainText("Paid");
		await expect(members.nth(2)).toContainText("No payment");
		await button("Connect wallet").click();
		await page
			.getByLabel("Synthetic account", { exact: true })
			.selectOption(payer);
		await button("Retry payment").click();
		await button("Confirm transaction").click();
		await expect(
			page.getByText("Transaction confirmed", { exact: true }),
		).toBeVisible();
		expect(await fee(blocked.address)).toBe(0n);
		const identifiers = await page
			.getByRole("dialog")
			.getByText(/^0x/)
			.allInnerTexts();
		const retryHash = identifiers.find(isHash);
		assert(retryHash);
		const retried = await readCollectionReceipt({
			deployment,
			publicClient,
			hash: retryHash,
		});
		expect(retried).toEqual([
			{
				status: "paid",
				owner: blocked.address,
				receiver: blocked.address,
				amountWei: blocked.amount,
			},
		]);
		await button("Done").click();
		await expect(members.nth(0)).toContainText("Rejected");
		await expect(members.nth(0)).toContainText("Claimable now: 0 ETH");
		await expect(button("Retry payment")).toHaveCount(0);
		await field.fill(nonCollection);
		await expect(members).toHaveCount(0);
	} finally {
		expect(await revertChain(deployment.rpcUrl, snapshot)).toBe(true);
	}
});
