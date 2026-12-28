import {
	type Address,
	type Chain,
	createWalletClient,
	custom,
	http,
	type Transport,
} from "viem";
import { foundry } from "viem/chains";

function developmentEndpoint(chain: Chain) {
	const endpoint = chain.rpcUrls.default.http[0];
	if (chain.id !== foundry.id || !endpoint || !URL.canParse(endpoint))
		return undefined;
	const { protocol, hostname } = new URL(endpoint);
	return ["http:", "https:"].includes(protocol) &&
		["localhost", "127.0.0.1", "[::1]"].includes(hostname)
		? endpoint
		: undefined;
}

export const isDevelopment = (chain: Chain) => !!developmentEndpoint(chain);

function session(
	kind: "injected" | "synthetic",
	chain: Chain,
	transport: Transport,
	account: Address,
) {
	return { kind, client: createWalletClient({ chain, transport, account }) };
}
export type Session = ReturnType<typeof session>;

async function verifyNetwork(
	client: Pick<Session["client"], "chain" | "getChainId">,
) {
	if ((await client.getChainId()) !== client.chain.id)
		throw new Error(
			`Wrong network. Switch to ${client.chain.name} (chain ${client.chain.id}) and reconnect.`,
		);
}

function activeAccount(accounts: Address[]) {
	const [address] = accounts;
	if (!address) throw new Error("Your wallet did not share an account.");
	return address;
}

export async function verifySession({ client, kind }: Session) {
	await verifyNetwork(client);
	const accounts = await client.getAddresses();
	const selected = client.account.address;
	if (
		kind === "synthetic"
			? !accounts.includes(selected)
			: activeAccount(accounts) !== selected
	)
		throw new Error("The wallet account changed. Reconnect and review again.");
}

export async function connectInjected(
	chain: Chain,
	provider: { request(request: { method: string }): Promise<unknown> },
) {
	const transport = custom(provider, { retryCount: 0 });
	const client = createWalletClient({ chain, transport });
	const address = activeAccount(await client.requestAddresses());
	await verifyNetwork(client);
	return session("injected", chain, transport, address);
}

export async function syntheticAccounts(chain: Chain) {
	const endpoint = developmentEndpoint(chain);
	if (!endpoint)
		throw new Error("Synthetic accounts require a local development network.");
	const transport = http(endpoint, {
		retryCount: 0,
		fetchOptions: { redirect: "error" },
	});
	const client = createWalletClient({ chain, transport });
	await verifyNetwork(client);
	const addresses = await client.getAddresses();
	return addresses.map((address) =>
		session("synthetic", chain, transport, address),
	);
}
