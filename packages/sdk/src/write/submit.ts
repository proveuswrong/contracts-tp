import type {
	Account,
	Address,
	Chain,
	Hex,
	PublicClient,
	Transport,
	WalletClient,
} from "viem";
import { foundry } from "viem/chains";

export type PreparedCall = Readonly<{
	chainId: number;
	address: Address;
	data: Hex;
	value: bigint;
}>;

const TIMESTAMP_ROLLOVER_RESERVE = 10_000n;

export async function submitPreparedCall({
	publicClient,
	walletClient,
	call,
}: {
	publicClient: PublicClient;
	walletClient: WalletClient<Transport, Chain, Account>;
	call: PreparedCall;
}) {
	const { address, chainId, data, value } = call;
	const { account, chain } = walletClient;
	if (
		chain.id !== chainId ||
		(await publicClient.getChainId()) !== chainId ||
		(await walletClient.getChainId()) !== chainId
	)
		throw new Error(
			"The signing or reading network differs from the reviewed deployment.",
		);
	const code = await publicClient.getCode({ address });
	if (!code || code === "0x")
		throw new Error("No contract is deployed at the reviewed destination.");
	const request = { account, to: address, data, value };
	await publicClient.call(request);
	const httpRpcAccountOnFoundryChain =
		chain.id === foundry.id &&
		account.type === "json-rpc" &&
		walletClient.transport.type === "http";
	async function pendingGasLimit() {
		const blockTag = "pending";
		const [estimate, block] = await Promise.all([
			publicClient.estimateGas({ ...request, blockTag }),
			publicClient.getBlock({ blockTag }),
		]);
		const padded = estimate + TIMESTAMP_ROLLOVER_RESERVE;
		return { gas: padded < block.gasLimit ? padded : block.gasLimit };
	}
	const gasLimit = httpRpcAccountOnFoundryChain ? await pendingGasLimit() : {};
	const hash = await walletClient.sendTransaction({
		...request,
		...gasLimit,
		chain,
	});
	return {
		hash,
		async waitForReceipt() {
			let replaced = false;
			const receipt = await publicClient.waitForTransactionReceipt({
				hash,
				onReplaced: ({ reason }) => {
					if (reason !== "repriced") replaced = true;
				},
			});
			if (replaced)
				throw new Error("The reviewed transaction was replaced or cancelled.");
			return receipt;
		},
	};
}
